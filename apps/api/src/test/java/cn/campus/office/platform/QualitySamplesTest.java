package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;
import cn.campus.office.ai.CampusAiGateway;
import static cn.campus.office.ai.CampusAiProvider.*;
import static cn.campus.office.platform.QualitySamples.*;
import static org.junit.jupiter.api.Assertions.*;

class QualitySamplesTest {
    private static final JsonMapper JSON=JsonMapper.builder().build();

    @Test void allScenesHaveTwoDistinctGoldLabelsAndOnlyTrustedSingleFieldInputs() {
        var dataset=snapshot(STANDARD);
        assertEquals(10,dataset.active().size());
        assertEquals(Set.of(Task.values()),dataset.active().stream().map(s->s.request().task()).collect(java.util.stream.Collectors.toSet()));
        for(var scene:ModelSettings.SCENES) {
            var labels=dataset.active().stream().filter(s->scene.equals(s.scene())).map(Sample::expected).toList();
            assertEquals(Set.of(true,false),new HashSet<>(labels));
        }
        for(var s:dataset.active()) {
            assertEquals(Set.of(s.field()),s.request().facts().keySet());
            assertTrue(CampusAiGateway.trustedEvidence(s.request()));
            assertEquals(s,JSON.readValue(JSON.writeValueAsString(s),Sample.class));
        }
        assertEquals(dataset.digest(),snapshot(STANDARD.reversed()).digest());
    }

    @Test void inactiveInputsDoNotInvalidateRegressionButEditingLabelsAndVersionsDoes() {
        var pending=risk("finance","joint_amount","high");
        assertFalse(pending.active());
        assertNull(pending.expected());
        var list=new ArrayList<>(STANDARD);
        var original=snapshot(list);
        list.add(pending);
        assertEquals(original.digest(),snapshot(list).digest());
        assertEquals(10,original.samples().size());
        var gold=new Sample(103,pending.source(),pending.scene(),pending.request(),pending.field(),true,true,2);
        list.add(gold);
        assertNotEquals(original.digest(),snapshot(list).digest());
        var changed=new Sample(103,gold.source(),gold.scene(),gold.request(),gold.field(),false,true,3);
        assertNotEquals(snapshot(List.of(gold)).digest(),snapshot(List.of(changed)).digest());
        assertThrows(OfficeError.class,()->snapshot(List.of(gold,changed)));
    }

    @Test void customSamplesCannotUseFreeTextOrExtraInformation() {
        var data=Map.<String,Object>of("scene","voucher","field","SIGNATURE","fact","WARNING","expected",true);
        var sample=custom(new Fields(data));
        assertEquals(Task.RECEIPT,sample.request().task());
        assertTrue(sample.request().signals().isEmpty());
        for(var values:List.of(Map.of("scene","other"),Map.of("field","PAYMENT_TERMS"),Map.of("fact","wrong"),
                Map.of("signals",List.of("invoice_number")),Map.of("expected","true"),Map.of("note","任意原文"))) {
            var bad=new HashMap<>(data);
            bad.putAll(values);
            assertThrows(OfficeError.class,()->custom(new Fields(bad)));
        }
        var bad=new Request(Task.INVOICE,Map.of(Field.INVOICE,Fact.WARNING),Map.of(Field.INVOICE,List.of("private_value")));
        assertThrows(OfficeError.class,()->new Sample(111,"advice","voucher",bad,Field.INVOICE,null,false,1));
    }

    @Test void activeDatasetBoundExcludesReplayedAndDisabledCandidates() {
        var rows=new ArrayList<Sample>();
        for(var field:List.of(Field.AMOUNT,Field.DATE,Field.PARTY,Field.MATERIAL,Field.INVOICE,
                               Field.SIGNATURE,Field.RECEIPT,Field.QUALITY))
            for(var fact:Fact.values())
                rows.add(custom(new Fields(Map.of("scene","voucher","field",field.name(),"fact",fact.name(),"expected",true))));
        assertEquals(MAX_ACTIVE,snapshot(rows.subList(0,MAX_ACTIVE)).active().size());
        assertEquals(409,assertThrows(OfficeError.class,()->snapshot(rows.subList(0,MAX_ACTIVE+1))).status);
    }

    @Test void voucherAndRiskCollectionKeepsOnlyServerCodesAndDeduplicates() {
        var data=List.of(new FinanceReview.Delta("buyer",null,"原公司","新公司"),
            new FinanceReview.Delta("taxCents",2,"123456","7890"),
            new FinanceReview.Delta("amountCents",2,"7890","123456"));
        var rows=voucher("invoice",data);
        assertEquals(List.of(Field.PARTY,Field.AMOUNT),rows.stream().map(Sample::field).toList());
        assertEquals(rows,voucher("invoice",data));
        assertTrue(rows.stream().allMatch(s->!s.active() && s.expected()==null));
        var encoded=JSON.writeValueAsString(rows);
        assertFalse(encoded.contains("公司") || encoded.contains("123456") || encoded.contains("7890"));
        assertEquals(List.of("manual_check"),risk("finance","private_123","manual")
            .request().signals().get(Field.QUALITY));
        assertEquals("contract",risk("contract","payment","high").scene());
        assertEquals("supplement",risk("finance","joint_limit","high").scene());
    }

    @Test void documentFeedbackProjectsOnlyFinanceFieldsAndNeverBecomesAnAnswer() {
        var hint=new AdviceEvidence.Hint(Field.AMOUNT,Fact.CONFLICT,List.of("receipt_amount_mismatch"),
            "原件标题","私密金额","人工说明",true,4);
        var plan=new AdvicePlan("voucher",Task.RECEIPT,"12345/6/policy",List.of(hint),true);
        var s=advice(plan).getFirst();
        assertFalse(s.active());
        assertNull(s.expected());
        assertFalse(JSON.writeValueAsString(s).matches("(?s).*(私密|原件|人工|12345).*"));
        assertTrue(advice(new AdvicePlan("supplement",Task.SUPPLEMENT,"1/2/3/returned/4",List.of(hint),true)).isEmpty());
        assertTrue(advice(new AdvicePlan("guide",Task.CLAIM_GUIDE,"1/2",List.of(hint),true)).isEmpty());
    }

    @Test void onlyDismissedOrCorrectedContractClausesBecomePending() {
        var evidence=new ContractReview.Evidence(1,1,"合同预付全部款项给甲公司",.98,List.of(0.,0.,.6,.9));
        var clauses=ContractReview.CODES.stream().map(c->new ContractReview.Finding(c,c,"high","原因","建议",List.of(evidence))).toList();
        var analysis=new ContractReview.Analysis("甲公司","乙公司","A",100L,List.of(),clauses);
        var review=new ContractReview.Review("张老师","2026","复核记录",false,List.of(
            new ContractReview.Decision("payment","dismissed","不同意"),
            new ContractReview.Decision("acceptance","confirmed","确认")));
        var doc=new ContractReview.Document(12,"合同原件",3,1,"ready",null,false,"ocr",1,analysis,review);
        var rows=contract(doc,100L);
        assertEquals(1,rows.size());
        assertEquals(Field.PAYMENT_TERMS,rows.getFirst().field());
        assertTrue(rows.getFirst().request().signals().get(Field.PAYMENT_TERMS).contains("advance_payment"));
        assertFalse(JSON.writeValueAsString(rows).matches("(?s).*(公司|老师|复核记录|合同|不同意).*"));
    }
}
