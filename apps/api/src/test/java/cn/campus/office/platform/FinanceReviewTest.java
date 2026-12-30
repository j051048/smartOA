package cn.campus.office.platform;

import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import static cn.campus.office.platform.FinanceReview.*;
import static org.junit.jupiter.api.Assertions.*;

class FinanceReviewTest {
    private Source doc(long id,String kind,String qty,Long price,Long total) {
        var line=new Line("展示台",qty,price,total,1,"测试行",0.98,1,List.of(0d,0d,1d,1d),null,null,null);
        var facts=new Facts(kind,id==1?"12345678":"22345678",null,total,List.of(line),List.of(),List.of(),"OCR",1,null,null,null,null,null,null);
        return new Source(id,"test.png","voucher","ready",null,Instant.EPOCH,false,facts);
    }
    private Set<String> codes(Result result) {
        var values=new HashSet<String>();
        for(var issue:result.issues()) values.add(issue.code());
        return values;
    }
    @Test void inclusivePriceAcrossBothDocumentsNeverAddsReceiptToInvoice() {
        for(long price:List.of(99999L,100000L,100001L)) {
            var docs=List.of(doc(1,"invoice","2.0",price,price*2),doc(2,"receipt","2",price,price*2));
            var result=evaluate(price*2,100000,docs,List.of());
            assertEquals(price*2,result.invoiceTotalCents());
            assertEquals(price*2,result.receiptTotalCents());
            assertEquals(price>=100000?2:0,result.issues().size());
            assertEquals(price>=100000?"warning":"manual_review",result.status());
            assertTrue(result.requiresManualReview());
            assertEquals("manual_review",evaluate(price*2,price+1,docs,List.of()).status());
        }
    }
    @Test void lineAmountUsesRecordedFigureAndInclusiveBoundary() {
        for(long amount:List.of(99999L,100000L,100001L,120000L)) {
            var docs=List.of(doc(1,"receipt","2",60000L,amount));
            assertFalse(codes(evaluate(amount,100000,docs,List.of())).contains("unit_price_at_or_above_limit"));
            var byLine=evaluate(amount,100000,RiskPolicies.Basis.line_amount,docs,List.of());
            assertEquals(RiskPolicies.Basis.line_amount,byLine.thresholdBasis());
            assertEquals(amount>=100000, codes(byLine).contains("line_amount_at_or_above_limit"));
            if(amount>=100000) assertTrue(byLine.issues().getFirst().message().contains("行合计"));
        }
        var missing=evaluate(120000,100000,RiskPolicies.Basis.line_amount,
            List.of(doc(1,"invoice","2",160000L,null)),List.of());
        assertTrue(codes(missing).contains("missing_line_amount"));
        assertFalse(codes(missing).contains("unit_price_at_or_above_limit"));
    }
    @Test void separateItemsAccumulateByCategoryAndQuantity() {
        var docs=List.of(doc(1,"invoice","1",125L,125L),doc(2,"invoice","1",125L,125L),doc(3,"receipt","2",125L,250L));
        var result=evaluate(250,100000,docs,List.of());
        assertEquals(250,result.invoiceTotalCents());
        assertTrue(result.issues().isEmpty());
    }
    @Test void oneCentMismatchAndDifferentQuantity() {
        var result=evaluate(200,100000,List.of(doc(1,"invoice","2",100L,200L),doc(2,"receipt","1",199L,199L)),List.of());
        assertEquals(Set.of("quantity_mismatch","receipt_amount_mismatch","document_amount_mismatch"),codes(result));
    }
    @Test void collisionsSuspendOnlyAffectedTotalsAndDistinguishCodes() {
        var one=doc(1,"invoice","1",125L,125L);
        var duplicate=new Source(3,"copy.pdf","voucher","ready",null,Instant.EPOCH,false,one.facts());
        var receipt=doc(2,"receipt","1",125L,125L);
        var result=evaluate(125,100000,List.of(one,duplicate,receipt),List.of());
        assertNull(result.invoiceTotalCents());
        assertEquals(125,result.receiptTotalCents());
        assertTrue(codes(result).contains("duplicate_invoice"));
        var a=new Source(4,"a","receipt","ready",null,Instant.EPOCH,false,receipt.facts(),"abc");
        var b=new Source(5,"b","receipt","ready",null,Instant.EPOCH,false,receipt.facts(),"abc");
        assertNull(evaluate(125,100000,List.of(a,b),List.of()).receiptTotalCents());
        assertFalse(sameInvoice("12345678","1111111111","12345678","2222222222"));
        assertTrue(sameInvoice("12345678",null,"12345678","2222222222"));
        assertTrue(sameInvoice("12345678901234567890","1111111111","12345678901234567890",null));
    }
    @Test void noPartialSumOnOcrFailureAndNoSilentSuccess() {
        var failed=new Source(3,"x.pdf","voucher","failed","timeout",Instant.EPOCH,false,null);
        var result=evaluate(100,100000,List.of(doc(1,"invoice","1",100L,100L),failed),List.of());
        assertNull(result.invoiceTotalCents());
        assertNull(result.receiptTotalCents());
        assertTrue(codes(result).containsAll(Set.of("incomplete_totals","recognition_failed")));
        assertTrue(result.requiresManualReview());
        var missing=evaluate(100,100000,List.of(doc(1,"receipt","1",null,null)),List.of());
        assertTrue(codes(missing).containsAll(Set.of("missing_total","missing_unit_price")));
    }
    @Test void kindsAndAmountsDoNotImplyAuthenticity() {
        var invoice=doc(1,"invoice","1",50L,50L);
        assertTrue(invoice.facts().valid());
        assertFalse(doc(1,"other","1",50L,50L).facts().valid());
        assertFalse(doc(1,"invoice","1",-1L,50L).facts().valid());
        assertNull(doc(1,"receipt","1",50L,50L).facts().invoiceNumber());
        assertEquals("12345678",invoice.facts().invoiceNumber());
        var comparison=new Issue("duplicate_invoice","warning","发票号码重复",1L,null);
        assertEquals("warning",evaluate(50,100000,List.of(invoice),List.of(comparison)).status());
        assertEquals("manual_review",evaluate(50,100000,List.of(invoice),List.of()).status());
    }
    @Test void unrelatedContractsSkippedAndJobsStayManual() {
        assertFalse(FinanceWorker.eligible("contract"));
        assertTrue(FinanceWorker.eligible("voucher"));
        for(String state:List.of("not_run","running","skipped")) {
            var result=evaluate(1,100000,List.of(new Source(2,"x","contract",state,null,null,false,null)),List.of());
            assertEquals(state.equals("skipped")?"manual_review":state,result.status());
            assertTrue(result.requiresManualReview());
        }
    }
}
