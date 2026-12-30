package cn.campus.office.platform;

import java.io.ByteArrayInputStream;
import java.time.Instant;
import java.util.*;
import java.util.zip.ZipInputStream;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.xpath.XPathFactory;
import org.junit.jupiter.api.Test;
import org.w3c.dom.Document;
import static cn.campus.office.platform.ClaimAccess.*;
import static cn.campus.office.platform.FinanceReview.*;
import static org.junit.jupiter.api.Assertions.*;

class VoucherWorkbookTest {
    private static final String TIME="2026-04-30T16:15:30.001Z";
    private static final String RECEIPT="00123456789012345678";
    private static final String REASON="=2+2 <核对原文> & \"修正\" \u000b";
    private static final String QUOTE="原".repeat(459)+"📝后续内容";
    private static final List<Double> BOX=List.of(0.1,0.2,0.7,0.23);

    private static byte[] report(boolean failed) {
        return report(failed,null);
    }
    private static byte[] report(boolean failed,JointReview.Result joint) {
        return report(failed,joint,RiskPolicies.Basis.unit_price);
    }
    private static Claim sampleClaim() {
        return new Claim(4,"BX-003",2,5,"张老师","教学部","procurement",100000L,"=SUM(1,2)","明细核对",
            "in_review",2,TIME,null,null,true,false,
            List.of(new Attachment(11,"发票.pdf",64,"invoice","发票")),
            List.of(new RecordItem(1,2,"王老师","rejected","需补充附件",TIME,"primary")),4,"材料清单",null,null,new ClaimAccess.Flow("默认四级审批",0,0,List.of()));
    }
    private static byte[] report(boolean failed,JointReview.Result joint,RiskPolicies.Basis basis) {
        var claim=sampleClaim();
        var doc=new DocumentReview(11,"发票.pdf","invoice","ready","invoice","PDFium",2,true,
            RECEIPT,"0000000888",113001L,
            List.of(new Line("耗材","1",100000L,100001L,2,QUOTE,0.92,8,BOX,"1000.001",13000L,"13"),
                    new Line("待复核","1000000000000001",null,null,2,"原始数量",0.51,9,BOX,null,null,null),
                    Line.added("补录品名")),
            List.of(new Evidence("发票号码",RECEIPT,1,"发票号码 "+RECEIPT,1,3,BOX)),
            100001L,13000L,"2026-04-30","星河学校","星河设备");
        var correction=new Edit(3,11,"财务甲",TIME,REASON,List.of(new Delta("amountCents",0,"100000","100001"),
            new Delta("number",null,null,RECEIPT),new Delta("addLine",2,null,"补录品名"),
            new Delta("deleteLine",3,"错误品名",null)));
        var report=failed?new Result("manual_review",true,100000,TIME,100000,null,null,
            List.of(new DocumentReview(11,"发票.pdf","invoice","failed","unknown",null,0,false,null,null,null,List.of(),
                List.of(),null,null,null,null,null)),
            List.of(new Issue("recognition_failed","manual_review","未识别到文字",11L,null))):
            new Result("warning",true,100000,TIME,100000,113001L,null,List.of(doc),
                List.of(new Issue(basis.name()+"_at_or_above_limit","warning",basis.label+"达到提醒值",11L,2),
                    new Issue("invoice_amount_mismatch","warning","请核对合计",null,null)),
                3,"private-token",true,List.of(correction),basis);
        return joint==null?VoucherWorkbook.write(claim,report,7,"导出人甲",Instant.parse(TIME)):
            VoucherWorkbook.write(claim,report,7,"导出人甲",Instant.parse(TIME),joint);
    }

    private static Map<String,Document> parts(boolean failed) throws Exception {
        return parts(report(failed));
    }
    private static Map<String,Document> parts(byte[] workbook) throws Exception {
        var parser=DocumentBuilderFactory.newDefaultInstance().newDocumentBuilder();
        var parts=new HashMap<String,Document>();
        try(var zip=new ZipInputStream(new ByteArrayInputStream(workbook))) {
            for(var part=zip.getNextEntry();part!=null;part=zip.getNextEntry()) {
                var xml=parser.parse(new ByteArrayInputStream(zip.readAllBytes()));
                assertFalse(xml.getDocumentElement().getTextContent().contains("private-token"));
                assertEquals(0,xml.getElementsByTagName("f").getLength());
                assertNull(parts.put(part.getName(),xml));
            }
        }
        return parts;
    }
    private static String xpath(Document doc,String query) throws Exception {
        return XPathFactory.newDefaultInstance().newXPath().evaluate(query,doc);
    }
    private static String value(Document doc,String ref) throws Exception { return xpath(doc,"//c[@r='"+ref+"']"); }

    @Test void reportIdentifiesTheBasisUsedForThisRevision() throws Exception {
        var sheets=parts(report(false,null,RiskPolicies.Basis.line_amount));
        assertEquals("行合计预警起点",value(sheets.get("xl/worksheets/sheet1.xml"),"C10"));
        assertEquals("行合计检查",value(sheets.get("xl/worksheets/sheet3.xml"),"I1"));
        assertEquals("行合计预警",value(sheets.get("xl/worksheets/sheet3.xml"),"I2"));
    }
    @Test void sevenSheetsSummaryAndIdentifiers() throws Exception {
        assertArrayEquals(report(false),report(false));
        var parts=parts(false);
        var book=parts.get("xl/workbook.xml");
        assertEquals(7,book.getElementsByTagName("sheet").getLength());
        for(int n=1;n<=7;n++) {
            var sheet=parts.get("xl/worksheets/sheet"+n+".xml");
            assertEquals("A2",xpath(sheet,"//pane[@state='frozen']/@topLeftCell"));
            if(n>1) assertEquals(xpath(sheet,"//dimension/@ref"),xpath(sheet,"//autoFilter/@ref"));
        }
        var summary=parts.get("xl/worksheets/sheet1.xml");
        assertTrue(value(summary,"A1").contains("BX-003"));
        assertEquals("=SUM(1,2)",value(summary,"B4"));
        assertEquals("2026-05-01 00:15:30",value(summary,"B6"));
        assertEquals("V7",value(summary,"D8"));
        assertEquals("130.01",value(summary,"D11"));
        assertEquals("",value(summary,"B12"));
        var docs=parts.get("xl/worksheets/sheet2.xml");
        assertEquals(RECEIPT,value(docs,"E2"));
        assertEquals("inlineStr",xpath(docs,"//c[@r='E2']/@t"));
        assertEquals("1130.01",value(docs,"H2"));
        assertEquals("n",xpath(docs,"//c[@r='H2']/@t"));
    }

    @Test void originalEvidenceAndCorrectedValuesRemainDistinct() throws Exception {
        var parts=parts(false);
        var lines=parts.get("xl/worksheets/sheet3.xml");
        assertEquals("1000.001",value(lines,"E2"));
        assertEquals("单价预警",value(lines,"I2"));
        assertEquals("1000.00",value(lines,"M2"));
        assertEquals("0.01",value(lines,"N2"));
        assertEquals("130.00",value(lines,"O2"));
        assertEquals("",value(lines,"M3"));
        assertEquals("inlineStr",xpath(lines,"//c[@r='D3']/@t"));
        assertEquals("待核对",value(lines,"I3"));
        assertEquals("补录品名",value(lines,"C4"));
        assertEquals("",value(lines,"J4"));
        assertEquals("",value(lines,"K4"));
        assertEquals("人工补录",value(lines,"L4"));
        assertEquals("整单",value(parts.get("xl/worksheets/sheet4.xml"),"B3"));
        var evidence=parts.get("xl/worksheets/sheet5.xml");
        assertFalse(evidence.getDocumentElement().getTextContent().contains("人工补录"));
        assertEquals("发票号码 "+RECEIPT,value(evidence,"G2"));
        assertEquals("2",value(evidence,"D3"));
        assertEquals("8",value(evidence,"E3"));
        assertEquals(QUOTE,value(evidence,"G3")+value(evidence,"G4"));
        var edits=parts.get("xl/worksheets/sheet6.xml");
        assertEquals("1000.00",value(edits,"E2"));
        assertEquals("1000.01",value(edits,"F2"));
        assertEquals(REASON.replace('\u000b','\uFFFD'),value(edits,"I2"));
        assertEquals("（空）",value(edits,"E3"));
        assertEquals(RECEIPT,value(edits,"F3"));
        assertEquals("补录明细",value(edits,"D4"));
        assertEquals("删除明细",value(edits,"D5"));
        assertEquals("退回",value(parts.get("xl/worksheets/sheet7.xml"),"D2"));
    }

    @Test void deletingFiveHundredRowsPreservesEveryOriginalValueAndReason() throws Exception {
        var original=VoucherChangesTest.facts("invoice");
        var raw=new Facts("invoice",RECEIPT,null,11300000L,Collections.nCopies(500,original.lines().getFirst()),
            List.of(),List.of(),"OCR",1,null,10000000L,1300000L,null,null,null);
        var deletions=new ArrayList<VoucherChanges.Field>();
        for(int i=0;i<500;i++) deletions.add(new VoucherChanges.Field("deleteLine",i,null));
        var changes=VoucherChanges.apply(raw,deletions);
        assertEquals(3000,changes.changes().size());
        String reason="核对".repeat(249)+"完成";
        var edit=new Edit(1,11,"甲",TIME,reason,changes.changes());
        var result=evaluate(11300000L,100000L,List.of(new Source(11,"发票.pdf","invoice","ready",null,
            Instant.parse(TIME),false,changes.facts())),List.of());
        var report=new Result(result.status(),true,100000L,TIME,result.claimAmountCents(),result.invoiceTotalCents(),
            null,result.documents(),result.issues(),1,"private-token",false,List.of(edit));
        var sheets=parts(VoucherWorkbook.write(sampleClaim(),report,7,"甲",Instant.parse(TIME)));
        assertEquals("",value(sheets.get("xl/worksheets/sheet4.xml"),"C2"));
        var edits=sheets.get("xl/worksheets/sheet6.xml");
        assertEquals(3001,edits.getElementsByTagName("row").getLength());
        assertEquals("明细第 500 项",value(edits,"C3001"));
        assertEquals("26.00",value(edits,"E3001"));
        assertEquals(reason,value(edits,"I3001"));
    }

    private static JointReview.Result joint(String status,boolean confirmed) {
        var proof=new JointReview.Evidence("amountCents",2,8,BOX,"预算金额 1200 元",0.95);
        var doc=new JointReview.Document(11,"审批单.pdf","purchase_approval","采购审批单","ready","approval",
            2,120000L,true,"2026-04-27","星河学校","星河设备",List.of(proof),List.of(),List.of(),false,null);
        return new JointReview.Result(status,100000,4,"材料清单",3,"private-token1",!confirmed,confirmed,List.of(
            new JointReview.Note(92,"财务乙",TIME,"=1+1","private-token1"),
            new JointReview.Note(81,"财务甲",TIME,"旧核对说明","private-token0")),List.of(doc),
            List.of(new JointReview.Count("purchase_approval","采购审批单",1,1,1,1),
                    new JointReview.Count("minutes","会议纪要",1,1,0,0)),
            List.of(new JointReview.Finding("completeness","joint_missing","high","缺少会议纪要",List.of(),null),
                new JointReview.Finding("date","joint_date","medium","核对先后顺序",List.of(11L),"date")));
    }
    @Test void readyJointReviewAddsCoverageEvidenceAndCurrentOpinionsWithoutTokens() throws Exception {
        var parts=parts(report(false,joint("ready",true)));
        assertEquals(12,parts.get("xl/workbook.xml").getElementsByTagName("sheet").getLength());
        for(int n=8;n<=12;n++) {
            var sheet=parts.get("xl/worksheets/sheet"+n+".xml");
            assertEquals("A2",xpath(sheet,"//pane[@state='frozen']/@topLeftCell"));
            assertEquals(xpath(sheet,"//dimension/@ref"),xpath(sheet,"//autoFilter/@ref"));
        }
        var summary=parts.get("xl/worksheets/sheet1.xml");
        assertEquals("已核对",value(summary,"B21"));
        assertEquals("2",value(summary,"D21"));
        assertEquals("3",value(summary,"D22"));
        var counts=parts.get("xl/worksheets/sheet8.xml");
        assertEquals("1",value(counts,"F2"));
        assertEquals("1",value(counts,"G3"));
        var docs=parts.get("xl/worksheets/sheet9.xml");
        assertEquals("1200.00",value(docs,"E2"));
        assertEquals("n",xpath(docs,"//c[@r='E2']/@t"));
        assertEquals("预算或上限",value(docs,"F2"));
        assertEquals("2026-04-27",value(docs,"G2"));
        assertEquals("星河设备",value(docs,"I2"));
        var risks=parts.get("xl/worksheets/sheet10.xml");
        assertEquals("整单",value(risks,"D2"));
        assertEquals("joint_missing",value(risks,"F2"));
        assertEquals("附件 11 · 审批单.pdf",value(risks,"D3"));
        var proof=parts.get("xl/worksheets/sheet11.xml");
        assertEquals("1200.00",value(proof,"C2"));
        assertEquals("2",value(proof,"D2"));
        assertEquals("8",value(proof,"E2"));
        assertEquals("预算金额 1200 元",value(proof,"G2"));
        var notes=parts.get("xl/worksheets/sheet12.xml");
        assertEquals("当前有效",value(notes,"A2"));
        assertEquals("历史已失效",value(notes,"A3"));
        assertEquals("=1+1",value(notes,"D2"));
        assertEquals("inlineStr",xpath(notes,"//c[@r='D2']/@t"));
    }
    @Test void partialJointResultDoesNotExportUnfinishedFindings() throws Exception {
        for(var state:List.of("not_run","running")) assertArrayEquals(report(false),report(false,joint(state,false)));
        var stale=parts(report(false,joint("ready",false)));
        assertEquals("待核对",value(stale.get("xl/worksheets/sheet1.xml"),"B21"));
        assertEquals("历史已失效",value(stale.get("xl/worksheets/sheet12.xml"),"A2"));
    }

    @Test void failedRecognitionDoesNotManufactureAmountsOrRows() throws Exception {
        var parts=parts(true);
        assertEquals("",value(parts.get("xl/worksheets/sheet1.xml"),"B11"));
        assertEquals("识别失败",value(parts.get("xl/worksheets/sheet2.xml"),"C2"));
        assertEquals("待核对",value(parts.get("xl/worksheets/sheet4.xml"),"A2"));
        for(int n:List.of(3,5,6)) assertEquals(1,parts.get("xl/worksheets/sheet"+n+".xml")
            .getElementsByTagName("row").getLength());
    }
}
