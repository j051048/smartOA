package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.JointReview.*;
import cn.campus.office.platform.MaterialRules.Requirement;

class JointChecksTest {
    private static final String BUYER="星河实验学校", SELLER="设备（上海）有限公司";
    private static final String SUBMITTED="2026-12-18T16:01:00Z"; // 19 December in Shanghai
    private static final List<Requirement> RULES=List.of(req("invoice"),req("receipt"),req("contract"),
        req("purchase_approval"),req("minutes"));

    private static Requirement req(String code) { return new Requirement(code,code,1,3); }
    private static Document doc(long id,String kind,Long cents,String date) {
        return material(id,kind,kind,cents,date,BUYER,SELLER,false,null);
    }
    private static Document material(long id,String code,String kind,Long cents,String date,String buyer,String seller,
                                     boolean limit,Long duplicate) {
        return new Document(id,"test",code,code,"ready",kind,1,cents,limit,date,buyer,seller,List.of(),
            List.of(),List.of(),"contract".equals(code),duplicate);
    }
    private static Check check(List<Requirement> rules,Document... docs) {
        return JointChecks.evaluate("procurement",200000,SUBMITTED,rules,List.of(docs));
    }
    private static List<Finding> with(Check result,String code) {
        return result.findings().stream().filter(f->f.code().equals(code)).toList();
    }
    private static Document cap(long cents,String date) {
        return material(4,"purchase_approval","approval",cents,date,BUYER,SELLER,true,null);
    }

    @Test void completeAndWithinBudgetWithSameDayAndFullWidthNames() {
        var result=check(RULES,doc(1,"invoice",200000L,"2026-12-18"),
            material(2,"receipt","receipt",200000L,"2026-12-19","星河 实验学校","设备(上海)有限公司",false,null),
            doc(3,"contract",200000L,"2026-12-15"),cap(250000L,"2026-12-15"),
            doc(5,"minutes",200000L,"2026-12-10"));
        assertEquals(List.of(),result.findings());
        assertTrue(result.requirements().stream().allMatch(c->c.submitted()==1 && c.verified()==1));
    }

    @Test void overBudgetWrongPartyDateAndSubtotalKeepSpecificEvidence() {
        var result=check(RULES,doc(1,"invoice",200000L,"2026-12-18"),doc(2,"receipt",190000L,"2026-12-19"),
            doc(3,"contract",200000L,"2026-12-15"),cap(150000L,"2026-12-20"),
            material(5,"minutes","minutes",200000L,"2026-12-10",BUYER,SELLER+"分公司",false,null));
        var amount=with(result,"joint_amount").getFirst();
        assertEquals(List.of(2L),amount.attachments());
        assertTrue(amount.message().contains("100.00 元"));
        assertEquals("high",with(result,"joint_limit").getFirst().level());
        assertTrue(with(result,"joint_date").stream().anyMatch(f->f.attachments().equals(List.of(4L,3L))));
        assertTrue(with(result,"joint_date").stream().anyMatch(f->f.attachments().equals(List.of(4L))));
        assertEquals("seller",with(result,"joint_party").getFirst().field());
    }

    @Test void onlyPinnedHardRequirementsCanBeMissing() {
        var invoice=material(1,"voucher","invoice",200000L,"2026-12-18",BUYER,SELLER,false,null);
        var result=check(List.of(req("voucher"),req("contract"),new Requirement("minutes","纪要",0,1)),invoice);
        assertEquals(1,with(result,"joint_missing").size());
        assertTrue(with(result,"joint_missing").getFirst().message().contains("contract"));
        assertTrue(with(result,"joint_incomplete").stream().anyMatch(f->f.message().contains("会议纪要")));
        var absent=check(List.of(req("invoice"),req("minutes")),doc(9,"invoice",200000L,"2026-12-12"));
        assertEquals(1,with(absent,"joint_missing").size());
    }

    @Test void unknownCannotProveCoverageAndIsNotConfirmedAbsent() {
        var custom=material(2,"custom_type","unknown",null,null,null,null,false,null);
        var result=check(List.of(req("invoice"),req("custom_type")),
            material(1,"invoice","unknown",null,null,null,null,false,null),custom);
        assertTrue(result.requirements().stream().allMatch(c->c.submitted()==1 && c.verified()==0));
        assertTrue(with(result,"joint_missing").isEmpty());
        assertFalse(with(result,"joint_incomplete").isEmpty());
    }

    @Test void wrongSlotCannotBypassContractReview() {
        var result=check(List.of(req("invoice")),material(1,"invoice","contract",200000L,"2026-12-10",
            BUYER,SELLER,false,null));
        assertEquals(0,result.requirements().getFirst().verified());
        for(var code:List.of("joint_kind","joint_missing","joint_contract")) assertFalse(with(result,code).isEmpty());
    }

    @Test void independentBillTotalsAndDuplicateNotCounted() {
        var result=check(List.of(new Requirement("invoice","发票",3,4),req("receipt")),
            doc(1,"invoice",180001L,"2026-12-19"),doc(2,"invoice",19999L,"2026-12-18"),
            material(3,"invoice","invoice",19999L,"2026-12-18",BUYER,SELLER,false,2L),
            doc(4,"receipt",200000L,"2026-12-17"));
        assertEquals(2,result.requirements().getFirst().verified());
        assertEquals(1,with(result,"joint_missing").size());
        assertEquals(List.of(3L,2L),with(result,"joint_duplicate").getFirst().attachments());
        assertTrue(with(result,"joint_amount").isEmpty());
        assertTrue(with(result,"joint_date").isEmpty());
    }

    @Test void missingAmountDateAndPartiesAreNotZeroOrAgreements() {
        var result=check(List.of(req("invoice"),req("receipt")),doc(1,"invoice",190000L,"2026-12-19"),
            material(2,"invoice","invoice",null,"2026-02-30","  ",null,false,null),
            doc(3,"receipt",200000L,"2026-12-17"));
        assertTrue(with(result,"joint_amount").isEmpty());
        var fields=with(result,"joint_incomplete").stream().map(Finding::field).toList();
        assertTrue(fields.containsAll(List.of("date","amountCents","buyer","seller")));
    }

    @Test void installmentsNeedReviewAndCapsStillApplyToContract() {
        var rules=List.of(req("contract"),req("purchase_approval"));
        var a=doc(1,"contract",300000L,"2026-12-11");
        var approval=cap(250000L,"2026-12-10");
        var result=check(rules,a,approval);
        assertEquals("manual",with(result,"joint_amount").getFirst().level());
        assertEquals(List.of(4L,1L),with(result,"joint_limit").getFirst().attachments());
        var several=check(rules,a,approval,doc(2,"contract",400000L,"2026-12-12"));
        assertTrue(with(several,"joint_amount").isEmpty());
        assertTrue(with(several,"joint_incomplete").stream().anyMatch(f->f.attachments().equals(List.of(1L,2L))));
    }

    @Test void acceptanceAndPriorApprovalAliasesAndReceiptsBeforeInvoices() {
        for(var alias:List.of("application_a","application_b","application_c","approval")) {
            var result=check(List.of(req(alias),req("acceptance"),req("invoice")),
                material(1,alias,"approval",200000L,"2026-12-12",BUYER,SELLER,true,null),
                material(2,"acceptance","receipt",200000L,"2026-12-13",BUYER,SELLER,false,null),
                doc(3,"invoice",200000L,"2026-12-14"));
            assertTrue(result.findings().isEmpty());
        }
    }
}
