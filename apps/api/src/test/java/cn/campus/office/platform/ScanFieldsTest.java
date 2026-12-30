package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.FinanceReview.*;
import static cn.campus.office.platform.ScanFields.*;
import static cn.campus.office.platform.VoucherChanges.*;
import static cn.campus.office.platform.VoucherChangesTest.*;

class ScanFieldsTest {
    private List<Suggestion> scan(String code,Facts original,Facts edited) {
        var raw=new PreflightEngine.Extraction(original,null,1,"PDFium",null);
        return from(new MaterialPreviews.Task(1,null,code,"ready",null,edited==null?0:1,raw,edited));
    }

    @Test void onlyInvoiceGrossWithReliableEvidenceIsEligible() {
        var f=facts("invoice");
        assertEquals(List.of("title","description"),scan("voucher",f,null).stream().map(Suggestion::field).toList());
        for(var score:List.of(.82,.95)) {
            var proof=new Evidence("价税合计","226.00",1,"价税合计 ￥226.00",score,4,BOX);
            var invoice=new Facts("invoice",f.number(),null,f.totalCents(),f.lines(),List.of(proof),List.of(),
                "PDFium",1,null,f.netCents(),f.taxCents(),f.date(),null,null);
            var rows=scan("invoice",invoice,null);
            if(score<.85) assertTrue(rows.stream().noneMatch(s->s.field().equals("amountCents")));
            else assertEquals(new Suggestion("amountCents","22600",1,proof.text()),rows.getFirst());
        }
        assertTrue(scan("voucher",facts("receipt"),null).isEmpty());
        assertTrue(scan("receipt",f,null).isEmpty());
        assertTrue(from(new MaterialPreviews.Task(1,null,"voucher","failed","timeout",0,null,null)).isEmpty());
    }

    @Test void correctionsAreNotPresentedAsOriginalQuotes() {
        var f=facts("invoice");
        var edited=apply(f,List.of(new Field("name",0,"办公纸"),new Field("totalCents",null,"19800"))).facts();
        var rows=scan("voucher",f,edited);
        assertEquals(List.of("19800","办公纸费用报账","报销办公纸费用"),rows.stream().map(Suggestion::value).toList());
        assertTrue(rows.stream().allMatch(s->s.page()==null && s.text().contains("修正")));
        assertFalse(scan("voucher",f,null).getFirst().value().contains("办公纸"));
    }

    @Test void retainedLocationsSurviveDeletionAndAppendedItemsHaveNoLocation() {
        var f=facts("invoice");
        var retained=new Line("投影仪","1",20000L,20000L,1,"投影仪 1 200",.99,5,BOX,"200",2600L,"13");
        var original=new Facts("invoice",null,null,22600L,List.of(f.lines().getFirst(),retained),List.of(),List.of(),
            "PDFium",1,null,20000L,2600L,null,null,null);
        var one=apply(original,List.of(new Field("deleteLine",0,null))).facts();
        var first=scan("invoice",original,one).getFirst();
        assertEquals(1,first.page());
        assertEquals(retained.evidence(),first.text());
        var blank=new Facts("invoice",null,null,null,List.of(),List.of(),List.of(),
            "OCR",1,null,null,null,null,null,null);
        var filled=apply(blank,List.of(new Field("addLine",0,"墨水"),new Field("amountCents",0,"300"))).facts();
        var title=scan("invoice",blank,filled).getFirst();
        assertTrue(title.value().startsWith("墨水"));
        assertTrue(title.text().contains("补录"));
        assertNull(title.page());
    }
    @Test void refuseMergedOrDuplicatedInvoicesEvenAfterCorrection() {
        for(String code:List.of("multiple_invoices","duplicate_invoice_copy")) {
            var original=new Facts("invoice",null,null,null,facts("invoice").lines(),List.of(),List.of(new Note(code,"核实",1)),
                "OCR",1,null,null,null,null,null,null);
            var edited=apply(original,List.of(new Field("totalCents",null,"1234"))).facts();
            assertTrue(scan("invoice",original,edited).isEmpty());
        }
    }

    @Test void explicitProcurementLabelsMustAgreeWithTheJointReview() {
        var fields=new JointReview.Fields("contract",null,false,null,"星河学校","设备公司",List.of(),List.of());
        var joint=new JointReview.Source("PDFium",1,null,fields);
        var analysis=new ContractReview.Analysis(null,null,"unknown",null,List.of(),List.of());
        var buyer=new Suggestion("buyer","星河学校",1,"采购人：星河学校");
        var seller=new Suggestion("seller","设备公司",1,"供货方：设备公司");
        for(var s:List.of(seller,new Suggestion("seller","异名公司",1,"供货方：异名公司"))) {
            var raw=new PreflightEngine.Extraction(null,analysis,1,"PDFium",joint,List.of(buyer,s));
            assertEquals(s==seller?List.of(buyer,seller):List.of(),
                from(new MaterialPreviews.Task(1,null,"contract","ready",null,0,raw,null)));
        }
    }

    @Test void rejectForeignFieldsOrMismatchedPartyAndPage() {
        var analysis=new ContractReview.Analysis("学校","供货公司","A",200000L,List.of(),List.of());
        var party=new Suggestion("partyB","供货公司",1,"乙方：供货公司");
        for(var s:List.of(party,new Suggestion("partyB","其他公司",1,"乙方：其他公司"),
                new Suggestion("project","新校区",1,"旧校区"),new Suggestion("project","新校区",2,"新校区"),
                new Suggestion("amountCents","200000",1,"合同额200000"))) {
            var raw=new PreflightEngine.Extraction(null,analysis,1,"PDFium",null,List.of(s));
            assertEquals(s==party?List.of(party):List.of(),
                from(new MaterialPreviews.Task(1,null,"contract","ready",null,0,raw,null)));
        }
    }
}
