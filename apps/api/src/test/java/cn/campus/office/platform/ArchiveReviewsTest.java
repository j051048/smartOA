package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.ClaimAccess.Attachment;
import static org.junit.jupiter.api.Assertions.*;

class ArchiveReviewsTest {
    private static final ObjectMapper JSON=new ObjectMapper();
    private static final List<Double> BOX=List.of(.1,.2,.8,.9);
    private static final Attachment FILE=new Attachment(5,"凭证.pdf",50,"voucher","报账凭证");
    private static final ContractReview.Report NONE=new ContractReview.Report("not_run",false,true,"full",List.of());

    private static FinanceReview.Result bill(RiskPolicies.Basis basis) {
        var line=new FinanceReview.Line("签字笔","2",490L,980L,2,"签字笔 2 4.90 9.80",.97,4,BOX,"4.90",null,null);
        var evidence=List.of(new FinanceReview.Evidence("价税合计","980",1,"¥9.80",.95,3,BOX),
            new FinanceReview.Evidence("开票日期","2026-10-01",1,"2026年10月1日",.84,2,BOX));
        var doc=new FinanceReview.DocumentReview(5,"凭证.pdf","voucher","ready","invoice","ocr",2,false,
            "12345678",null,980L,List.of(FinanceReview.Line.added("补录"),line),evidence,null,null,"2026-10-01","甲","乙");
        var edit=new FinanceReview.Edit(1,5,"财务","2026-10-02","原件核对",
            List.of(new FinanceReview.Delta("name",1,"圆珠笔","签字笔")));
        return new FinanceReview.Result("ready",true,980,"2026-10-02",1000,980L,null,List.of(doc),List.of(),
            1,"live-bill",true,List.of(edit),basis);
    }

    @Test void highlightsFreezeAggregateMismatchThresholdBasisAndOriginalRowsOnly() {
        var report=bill(RiskPolicies.Basis.line_amount);
        var page=ArchiveReviews.annotations(List.of(FILE),report,NONE).getFirst();
        assertTrue(page.voucher());
        assertEquals(2,page.pages());
        assertEquals(List.of("high","medium","high"),page.marks().stream().map(m->m.finding().level()).toList());
        var line=page.marks().getLast();
        assertEquals("明细 2 · 签字笔",line.finding().title());
        assertEquals(2,line.e().page());
        assertEquals(BOX,line.e().box());
        assertEquals("low",ArchiveReviews.annotations(List.of(FILE),bill(RiskPolicies.Basis.unit_price),NONE)
            .getFirst().marks().getLast().finding().level());
        assertEquals(page,JSON.readValue(JSON.writeValueAsString(page),ArchiveReviews.Annotated.class));
    }

    @Test void humanConclusionsSurviveWithoutWritePermissionsOrOptimisticLockTokens() {
        var r=ArchiveReviews.readOnly(bill(RiskPolicies.Basis.unit_price));
        var note=new JointReview.Note(7,"财务","2026-10-02","合同金额已核对","live-joint");
        var joint=ArchiveReviews.readOnly(new JointReview.Result("ready",1000,3,"制度",1,
            "live-joint",true,true,List.of(note),List.of(),List.of(),List.of()));
        var item=new FinanceClearance.Item("receipt-5","签收单","explain",5L,List.of("提示"),"live-check");
        var entry=new FinanceClearance.Entry(item,"财务","confirmed","对照原件签收","2026-10-02",true,2,980,"unit_price");
        var c=ArchiveReviews.readOnly(new FinanceClearance.Report(true,true,true,false,2,980,"unit_price",
            List.of(item),List.of(entry),0));
        assertFalse(r.canEdit() || joint.canConfirm() || c.canReview());
        assertTrue(joint.confirmed());
        assertEquals("签字笔",r.history().getFirst().changes().getFirst().after());
        assertEquals(note.note(),joint.history().getFirst().note());
        assertEquals(entry.note(),c.history().getFirst().note());
        assertTrue(c.history().getFirst().late());
        assertFalse(JSON.writeValueAsString(List.of(r,joint,c)).contains("live-"));
        assertEquals("live-check",item.token());
    }

    @Test void unreadableOrMissingOcrKeepsTraceWithoutInventingCoordinates() {
        String malformed="{\"engine\":\"old\",\"unexpected\":\"secret\"}";
        var raw=ArchiveReviews.source("ready",2,"old",null,malformed,RiskCenterReports.facts(JSON,malformed,false));
        assertEquals("failed",raw.state());
        assertEquals("invalid_evidence",raw.error());
        assertEquals(2,raw.attempt());
        assertEquals(64,raw.resultSha256().length());
        assertNull(raw.result());
        assertFalse(JSON.writeValueAsString(raw).contains("secret"));
        assertNull(RiskCenterReports.analysis(JSON,"{",1));
        assertNull(RiskCenterReports.analysis(JSON,"{}",1));
        assertEquals("not_run",ArchiveReviews.source(null,0,null,null,null,null).state());
        assertEquals("queued",ArchiveReviews.source("queued",1,"ocr",null,null,null).state());
        var missing=FinanceReview.evaluate(1000,980,List.of(
            new FinanceReview.Source(5,"凭证.pdf","voucher","failed","timeout",null,false,null)),List.of());
        assertTrue(ArchiveReviews.annotations(List.of(FILE),missing,NONE).isEmpty());
    }

    @Test void contractArchiveRetainsFindingsAndReviewButApplicantProjectionDoesNot() {
        var file=new Attachment(9,"合同.pdf",100,"contract","合同");
        var claim=new ClaimAccess.Claim(1,"BX",1,2,"经办人","总务处","procurement",1000,"办公用品","采购","approved",
            4,"2026-10-02","2026-10-05","DA",false,false,List.of(file),List.of(),2,"制度",null,null,null);
        var e=new ContractReview.Evidence(2,8,"验收条款",.96,BOX);
        var findings=ContractReview.CODES.stream().map(code->new ContractReview.Finding(code,code,"manual","原始解释",
            "复核建议",code.equals("acceptance")?List.of(e):List.of())).toList();
        var analysis=new ContractReview.Analysis("甲","乙","A",1200L,List.of(),findings);
        var decision=new ContractReview.Review("复核员","2026-10-03","复核完成",false,
            List.of(new ContractReview.Decision("acceptance","confirmed","已查验")));
        var doc=new ContractReview.Document(9,"合同.pdf",11,1,"ready",null,true,"ocr",2,analysis,decision);
        var full=ContractReview.report(claim,List.of(doc),"full",false,false);
        assertFalse(full.canReview());
        assertEquals(decision,full.documents().getFirst().review());
        assertEquals(1,full.documents().getFirst().analysis().notices().size());
        assertTrue(analysis.notices().isEmpty());
        var marked=ArchiveReviews.annotations(List.of(file),bill(RiskPolicies.Basis.unit_price),full).getFirst();
        assertFalse(marked.voucher());
        assertEquals(List.of(new ArchiveReviews.Mark(e,new ArchiveReviews.Label("acceptance","manual"))),marked.marks());
        var preview=ContractReview.report(claim,List.of(doc),"preview",true,false);
        assertNull(preview.documents().getFirst().review());
        assertFalse(JSON.writeValueAsString(preview).contains("原始解释"));
    }
}
