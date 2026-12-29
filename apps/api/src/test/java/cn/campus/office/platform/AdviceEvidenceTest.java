package cn.campus.office.platform;

import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import cn.campus.office.ai.CampusAiProvider.*;
import static cn.campus.office.platform.AdviceEvidence.*;
import static cn.campus.office.platform.ContractReview.*;
import static org.junit.jupiter.api.Assertions.*;

class AdviceEvidenceTest {
    private static final List<Double> BOX=List.of(0d,0d,1d,1d);
    private static final String PRIVATE="PRIVATE_PAYLOAD_987654321";
    private static Document contractDoc(String role,int pages) {
        var rows=List.of("乙方可单方解除","除非不可抗力，乙方不得免除赔偿责任","逾期需支付滞纳金",
            "甲方先全额预付，逾期未回复视为验收合格","不提供免费保修","由乙方所在地法院管辖");
        var findings=new ArrayList<Finding>();
        for(int i=0;i<6;i++) findings.add(new Finding(CODES.get(i),"测试项",i==3?"high":i==1?"low":"medium",
            "规则原因","原件复核",List.of(new Evidence(i+1,1,rows.get(i)+PRIVATE,i==4?0.7:0.98,BOX))));
        var analysis=new Analysis(PRIVATE,PRIVATE,role,1234567L,List.of(),findings);
        return new Document(31,PRIVATE,19,2,"ready",null,false,"local",pages,analysis,null);
    }
    private static Hint find(List<Hint> hints,String signal) {
        return hints.stream().filter(h->h.signals().contains(signal)).findFirst().orElseThrow();
    }

    @Test void semanticFlagsRespectRolesNegationEvidenceAndSeverity() {
        var hints=contract(contractDoc("A",6),500,false);
        assertEquals(7,hints.size());
        var first=hints.getFirst();
        assertEquals(Field.ACCEPTANCE,first.field());
        assertEquals(Fact.HIGH_RISK,first.fact());
        assertEquals(4,first.page());
        assertTrue(first.signals().containsAll(List.of("school_a","full_payment","advance_payment","deemed_acceptance")));
        assertEquals(6,find(hints,"counterparty_venue").page());
        assertEquals(5,find(hints,"low_confidence").page());
        assertEquals(3,find(hints,"late_charge").page());
        assertEquals(1,find(hints,"unilateral").page());
        assertEquals(Field.AMOUNT,find(hints,"contract_amount_mismatch").field());
        var denied=find(hints,"negated");
        assertTrue(denied.signals().contains("conditional"));
        assertFalse(denied.warning());
        var request=new Request(Task.CONTRACT,Map.of(denied.field(),denied.fact()),Map.of(denied.field(),denied.signals()));
        assertFalse(request.allows(denied.field(),Advice.CLARIFY_LIABILITY));
        assertTrue(request.allows(denied.field(),Advice.COMPARE_ORIGINAL));
        assertFalse(hints.toString().contains(PRIVATE));
        assertFalse(hints.toString().contains("1234567"));
    }

    @Test void untrustedEvidenceNeverProducesAPageOrUnjustifiedAmountConflict() {
        var invalid=contract(contractDoc("A",5),100,false);
        assertEquals(1,invalid.size());
        assertNull(find(invalid,"missing_evidence").page());
        var group=contract(contractDoc("B",6),100,true);
        assertFalse(find(group,"multiple_contracts").warning());
        assertTrue(group.stream().noneMatch(h->h.signals().contains("counterparty_venue")
            || h.signals().contains("contract_amount_mismatch")));
        assertTrue(contract(contractDoc("unknown",6),1234567,false).stream().anyMatch(h->h.field()==Field.PARTY));
    }

    private static FinanceReview.Source source(long id,String kind,long cents) {
        var line=new FinanceReview.Line(PRIVATE,"2",cents/2,cents,2,PRIVATE,0.99,3,BOX,null,null,null);
        var facts=new FinanceReview.Facts(kind,"12345678",null,cents,List.of(line),List.of(),List.of(),
            "OCR",2,null,null,null,null,PRIVATE,PRIVATE);
        return new FinanceReview.Source(id,PRIVATE,kind,"ready",null,Instant.EPOCH,false,facts);
    }

    @Test void checksUseEffectiveBasisTotalsAndSafeSignalsOnly() {
        var docs=List.of(source(1,"receipt",10000),source(2,"invoice",9999));
        var issues=List.of(new FinanceReview.Issue("duplicate_invoice","warning",PRIVATE,2L,null),
            new FinanceReview.Issue("not_an_allowed_signal","manual_review",PRIVATE,1L,99));
        var bill=FinanceReview.evaluate(10000,10000,RiskPolicies.Basis.line_amount,docs,issues);
        var hints=voucher(bill);
        var over=find(hints,"line_amount_at_or_above_limit");
        assertTrue(over.detail().contains("行合计") && over.detail().contains("100.00"));
        assertEquals(2,over.page());
        assertFalse(voucher(FinanceReview.evaluate(10000,10000,docs,issues)).contains(over));
        assertTrue(find(hints,"duplicate_invoice").warning());
        assertTrue(find(hints,"invoice_amount_mismatch").warning());
        assertTrue(find(hints,"document_amount_mismatch").warning());
        assertFalse(find(hints,"verify_signature").warning());
        assertNull(find(hints,"manual_check").page());
        for(String hidden:List.of(PRIVATE,"not_an_allowed_signal","12345678")) assertFalse(hints.toString().contains(hidden));
    }

    @Test void editsAndIncompleteRecognitionRemainHumanChecks() {
        var bill=new FinanceReview.Result("running",true,500,null,200,null,null,List.of(),
            List.of(),1,PRIVATE,false,List.of());
        var hints=voucher(bill);
        assertEquals(Fact.PENDING,find(hints,"missing_evidence").fact());
        assertEquals(Fact.REQUIRED,find(hints,"manual_correction").fact());
        assertFalse(hints.toString().contains(PRIVATE));
    }
}
