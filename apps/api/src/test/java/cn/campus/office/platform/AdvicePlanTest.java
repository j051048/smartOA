package cn.campus.office.platform;

import static cn.campus.office.ai.CampusAiProvider.*;
import static org.junit.jupiter.api.Assertions.*;
import cn.campus.office.platform.AdviceEvidence.Hint;
import java.util.*;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

class AdvicePlanTest {
    private static final ObjectMapper JSON=new ObjectMapper();
    private static final MaterialCatalog.Preview POLICY=new MaterialCatalog.Preview("repair",300000,"below_10000",
        true,false,List.of(),List.of("部门","财务"),5,"校方清单",List.of(
            new MaterialRules.Requirement("invoice","发票",1,2),
            new MaterialRules.Requirement("application_c","事前申请 C",1,1),
            new MaterialRules.Requirement("custom_item","内部材料",1,1)),true,true,1,999999);

    @Test void exactChecklistUsesPublishedCountsAndOnlyKnownCodesLeaveCampus() {
        var hints=AdviceMaterials.guide(POLICY,List.of("invoice","invoice","invoice","outsider"),true);
        assertTrue(hints.stream().anyMatch(h->h.title().contains("还需 1 份事前申请 C")));
        assertTrue(hints.stream().anyMatch(h->h.title().contains("份数超限")));
        assertTrue(hints.stream().anyMatch(h->h.title().contains("分类待调整")));
        assertTrue(hints.stream().anyMatch(h->h.field()==Field.BUDGET));
        var plan=new AdvicePlan("guide",Task.CLAIM_GUIDE,"5",hints,true);
        var data=JSON.writeValueAsString(plan.project());
        assertTrue(data.contains("missing_application_c"));
        for(String token:List.of("outsider","custom_item","300000","999999","清单","材料","事前申请")) assertFalse(data.contains(token));
        assertEquals(plan.project(),JSON.readValue(data,Request.class));
        assertTrue(plan.pending().manualReview());
    }

    @Test void preferStrongestEvidenceAndRejectInconsistentAdvice() {
        var weak=new Hint(Field.LIABILITY,Fact.REQUIRED,List.of("negated"),"低关注","示例A","原有建议",false,1);
        var risk=new Hint(Field.LIABILITY,Fact.HIGH_RISK,List.of("liability_cap"),"高风险","示例B","人工确认",true,2);
        var plan=new AdvicePlan("contract",Task.CONTRACT,"1",List.of(weak,risk),true);
        var request=plan.project();
        assertEquals(List.of("liability_cap"),request.signals().get(Field.LIABILITY));
        var report=plan.resolved(request,Map.of(Field.LIABILITY,Advice.CLARIFY_LIABILITY));
        assertEquals("llm",report.source());
        assertEquals("原有建议",report.items().getFirst().action());
        assertTrue(report.items().getLast().action().startsWith("人工确认"));
        assertEquals(2,report.items().getLast().page());
        assertEquals("warning",report.items().getLast().level());
        assertEquals("rule",plan.resolved(request,Map.of(Field.LIABILITY,Advice.ADD_INVOICE)).source());
        assertEquals("rule",plan.resolved(request,Map.of(Field.DATE,Advice.VERIFY_DATE)).source());
        assertEquals("rule",plan.resolved(request,Map.of()).source());
    }

    @Test void materialsHaveNoFreeTextAndInputBindsSourceAndEngine() {
        assertTrue(AdviceInputs.materials(List.of()).isEmpty());
        assertEquals(List.of("a1","a1","b2"),AdviceInputs.materials(List.of("b2","a1","a1")));
        for(Object value:List.of("text",List.of(1),List.of("凭证"),List.of("contract "),Collections.nCopies(9,"invoice")))
            assertThrows(OfficeError.class,()->AdviceInputs.materials(value));
        var hints=AdviceMaterials.guide(POLICY,List.of(),false);
        var plan=new AdvicePlan("guide",Task.CLAIM_GUIDE,"version-a",hints,true);
        var request=plan.project();
        byte[] hash=AdviceJobs.fingerprint(plan,request,"one");
        assertArrayEquals(hash,AdviceJobs.fingerprint(plan,JSON.readValue(JSON.writeValueAsBytes(request),Request.class),"one"));
        assertFalse(Arrays.equals(hash,AdviceJobs.fingerprint(plan,request,"two")));
        assertFalse(Arrays.equals(hash,AdviceJobs.fingerprint(new AdvicePlan("guide",Task.CLAIM_GUIDE,"version-b",hints,true),request,"one")));
    }

    @Test void jointExplanationKeepsReasonsLocal() {
        var data=new JointReview.Result("ready",101,2,"正式制度",1,"token",true,false,List.of(),List.of(),
            List.of(new JointReview.Count("invoice","发票",2,3,1,0)),
            List.of(new JointReview.Finding("party","joint_party","high","校内公司甲",List.of(19L),"seller")));
        var hints=AdviceMaterials.supplement(data);
        assertTrue(hints.getFirst().title().contains("还需 1 份发票"));
        assertEquals(Field.PARTY,hints.getLast().field());
        var projection=new AdvicePlan("supplement",Task.SUPPLEMENT,"revision",hints,true).project();
        assertFalse(JSON.writeValueAsString(projection).contains("公司甲"));
        assertTrue(projection.allows(Field.INVOICE,Advice.ADD_INVOICE));
    }
}
