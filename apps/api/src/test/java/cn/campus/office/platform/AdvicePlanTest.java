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

    private static FinanceReview.DocumentReview bill(String declared,String kind) {
        return new FinanceReview.DocumentReview(1L,"local",declared,"ready",kind,"local",1,false,null,null,100L,
            List.of(),List.of(),null,null,null,null,null);
    }

    @Test void enforceBothDeclaredAndRecognizedAgentSwitches() {
        assertNull(AdviceInputs.voucherTask(List.of(bill("invoice","unknown")),true,true));
        assertNull(AdviceInputs.voucherTask(List.of(bill("invoice","receipt")),false,true));
        assertNull(AdviceInputs.voucherTask(List.of(bill("acceptance","invoice")),true,false));
        assertNull(AdviceInputs.voucherTask(List.of(bill("invoice","unknown"),bill("receipt","receipt")),false,true));
        assertEquals(Task.RECEIPT,AdviceInputs.voucherTask(List.of(bill("acceptance","receipt")),false,true));
        assertEquals(Task.INVOICE,AdviceInputs.voucherTask(List.of(bill("voucher","invoice")),true,false));
    }

    @Test void queueKeepsOnlyReferencesForPrivateClaimsAndNoAmountForGuidance() {
        var plan=new AdvicePlan("contract",Task.CONTRACT,"version-1",List.of(
            new Hint(Field.LIABILITY,Fact.HIGH_RISK,List.of("liability_cap"),"高风险","内部理由","复核",true,1)),true);
        var body=Map.<String,Object>of("scene","contract","claimId",8L,"revision",1L,"attachmentId",72L);
        var target=AdviceJobs.Target.from("tag",plan,plan.project(),body);
        String stored=JSON.writeValueAsString(target);
        assertFalse(stored.contains("内部理由") || stored.contains("liability_cap"));
        assertEquals(body,JSON.readValue(stored,AdviceJobs.Target.class).reference("contract"));
        var guide=new AdvicePlan("guide",Task.CLAIM_GUIDE,"5/1",AdviceMaterials.guide(POLICY,List.of(),false),true);
        var draft=AdviceJobs.Target.from("tag",guide,guide.project(),Map.of("amountCents",300000));
        assertFalse(JSON.writeValueAsString(draft).contains("300000"));
        assertEquals(guide.project(),draft.guide());
    }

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

    private static JointReview.Document document(long id,String code,String kind,long amount) {
        return new JointReview.Document(id,"附件",code,code,kind==null?"failed":"ready",kind,1,amount,false,
            "2026-01-01","学校","供应商",List.of(),List.of(),List.of(),false,null);
    }

    @Test void onlyCompletedSourcesFromAnotherEngineAreReportedAsIncompatible() {
        assertEquals(new JointReports.SourceState("not_run",true),JointReports.classify("ready","old","new"));
        var missing=new JointReports.SourceState("not_run",false);
        assertEquals(missing,JointReports.classify(null,null,"new"));
        assertEquals(missing,JointReports.classify("failed","old","new"));
        assertEquals(missing,JointReports.classify("ready","old","unavailable"));
        assertEquals(new JointReports.SourceState("ready",false),JointReports.classify("ready","new","new"));
        assertEquals(new JointReports.SourceState("running",false),JointReports.classify("queued","new","new"));
    }

    @Test void incompatibleSourcesAreExplainedWithoutCallingAProviderOrChangingArchiveShape() {
        var docs=new ArrayList<JointReview.Document>();
        for(String code:List.of("invoice","invoice","receipt","contract")) {
            docs.add(new JointReview.Document(docs.size()+1L,"附件",code,code,"not_run","unknown",0,null,
                false,null,null,null,List.of(),List.of(),List.of(),false,null));
        }
        var result=new JointReview.Result("not_run",19210,1,"制度",0,"a".repeat(64),false,false,List.of(),
            docs,List.of(),List.of(),4);
        assertTrue(JSON.writeValueAsString(result).contains("\"differentEngineCount\":4"));
        var archive=ArchiveReviews.readOnly(result);
        var old=JSON.writeValueAsString(archive);
        assertFalse(old.contains("differentEngineCount"));
        assertEquals(archive,JSON.readValue(old,JointReview.Result.class));
        for(boolean archived:List.of(false,true)) {
            var plan=AdviceMaterials.financeSupplement("4/2/",result,archived,true);
            assertFalse(plan.enabled());
            var report=plan.unavailable();
            assertTrue(report.manualReview());
            assertNull(report.adviceId());
            assertTrue(report.message().contains("4 份材料"));
            assertTrue(report.message().contains("其他版本"));
            assertTrue(report.message().contains("未调用模型"));
            assertTrue(report.items().getFirst().action().contains(archived?"电子档案":"重新核验"));
        }
        for(var body:List.<Map<String,Object>>of(Map.of(),Map.of("archiveToken","b".repeat(64)))) {
            assertEquals(409,assertThrows(OfficeError.class,()->JointApi.checkArchiveRetry(body,result)).status);
        }
        assertDoesNotThrow(()->JointApi.checkArchiveRetry(Map.of("archiveToken",result.token()),result));
    }

    @Test void missingJointInputNeverStartsAdviceOrReportsMissingAttachments() {
        var env=new org.springframework.mock.env.MockEnvironment().withProperty("CAMPUS_AI_ENABLED","1");
        var gateway=new cn.campus.office.ai.CampusAiGateway(env,null);
        var jobs=new AdviceJobs(new OfficeStore(null),null,gateway,JSON,null,null,null);
        var rules=List.of(new JointReview.Count("receipt","签收单",1,1,0,0));
        for(var status:List.of("not_run","running","ready")) {
            var failed=List.of(document(1,"invoice",null,0));
            var result=new JointReview.Result(status,10000,2,"制度",1,"token",false,false,
                List.of(),failed,rules,List.of());
            var plan=AdviceMaterials.financeSupplement("4/2/",result,true,true);
            assertFalse(plan.enabled());
            var report=jobs.lookup(1L,plan,Map.of());
            assertEquals("fallback",report.state());
            assertEquals("rule",report.source());
            assertTrue(report.manualReview());
            assertNull(report.adviceId());
            assertTrue(report.message().contains("未调用模型"));
            assertTrue(report.message().contains(status.equals("running")?"仍在进行":"缺少生成补正建议的依据"));
            assertEquals(1,report.items().size());
            assertTrue(report.items().getFirst().action().contains("电子档案"));
            assertFalse(JSON.writeValueAsString(report).contains("签收单"));
            assertTrue(AdviceMaterials.financeSupplement("4/2/",result,false,true).unavailable()
                .items().getFirst().action().contains(status.equals("running")?"刷新":"材料联合审核"));
        }
        var valid=new JointReview.Result("ready",10000,2,"制度",1,"token",true,false,List.of(),
            List.of(document(1,"invoice","invoice",10000)),rules,List.of());
        var eligible=AdviceMaterials.financeSupplement("4/2/",valid,false,true);
        assertTrue(eligible.enabled());
        assertEquals(Task.SUPPLEMENT,eligible.project().task());
        assertEquals(Fact.MISSING,eligible.project().facts().get(Field.RECEIPT));
        var resolved=eligible.resolved(eligible.project(),Map.of(Field.RECEIPT,Advice.ADD_RECEIPT));
        assertEquals("llm",resolved.source());
        assertTrue(resolved.manualReview());
        assertFalse(AdviceMaterials.financeSupplement("4/2/",valid,false,false).enabled());
    }

    @Test void jointChecklistSeparatesInvoiceReceiptAndInvalidOriginalFromShortCount() {
        var docs=List.of(document(1,"invoice","invoice",11000),document(2,"receipt","receipt",12000),
            document(3,"contract","minutes",10000),document(4,"application_c",null,0));
        var check=JointChecks.evaluate("procurement",10000,"2026-01-02T00:00:00Z",List.of(
            new MaterialRules.Requirement("invoice","发票",2,3),
            new MaterialRules.Requirement("receipt","签收单",1,1),
            new MaterialRules.Requirement("contract","合同",1,1),
            new MaterialRules.Requirement("application_c","事前申请 C",1,1)),docs);
        var hints=AdviceMaterials.supplement(new JointReview.Result("ready",10000,2,"正式制度",1,"token",
            true,false,List.of(),docs,check.requirements(),check.findings()));
        var amounts=hints.stream().filter(h->h.field()==Field.AMOUNT).map(Hint::detail).toList();
        assertEquals(2,amounts.size());
        assertTrue(amounts.getFirst().contains("发票合计 110.00"));
        assertTrue(amounts.getLast().contains("签收单合计 120.00"));
        assertEquals("还需 1 份发票",hints.getFirst().title());
        assertFalse(hints.stream().anyMatch(h->h.detail().contains("「发票」应交")));
        assertTrue(hints.stream().anyMatch(h->h.detail().contains("「合同」至少需")));
        assertTrue(hints.stream().anyMatch(h->h.detail().contains("「事前申请 C」至少需")));
    }

    @Test void jointChecklistFitsBothClientsAndPointsToUnabridgedReport() {
        var findings=new ArrayList<JointReview.Finding>();
        for(long i=1;i<=65;i++) findings.add(new JointReview.Finding("party","joint_party","high",
            i==1?"甲".repeat(2001):"名称差异",List.of(i),"seller"));
        findings.add(findings.getFirst());
        var hints=AdviceMaterials.supplement(new JointReview.Result("ready",10000,2,"正式制度",1,"token",
            true,false,List.of(),List.of(),List.of(),findings));
        assertEquals(64,hints.size());
        assertTrue(hints.stream().allMatch(h->h.detail().length()<=2000));
        assertTrue(hints.getFirst().detail().contains("联合审核报告"));
        assertEquals("还有 2 项待核对",hints.getLast().title());
    }
}
