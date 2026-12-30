package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import cn.campus.office.platform.PurchaseMatching.Allocation;
import cn.campus.office.platform.PurchaseMatching.Share;
import cn.campus.office.platform.PurchaseStock.Line;

class PurchaseStockTest {
    private static final Map<Long,Long> LIMITS=Map.of(1L,10_001L,2L,49_999L,3L,0L);
    private static Fields parts(Object... rows) {
        return new Fields(Map.of("allocations",List.of(rows)));
    }
    private static Map<String,Object> part(long batch,Object amount) {
        return Map.of("batchId",batch,"amountCents",amount);
    }
    private static void denied(int status,Runnable action) {
        assertEquals(status,assertThrows(OfficeError.class,action::run).status);
    }

    @Test void legacyBatchIdsConsumeExactlyTheAvailableBalance() {
        var old=new Fields(Map.of("batchIds",List.of(1,2L)));
        assertEquals(List.of(new Allocation(1,10_001),new Allocation(2,49_999)),
            PurchaseMatching.parse(old,LIMITS,60_000));
        denied(409,()->PurchaseMatching.parse(old,LIMITS,59_999));
        denied(409,()->PurchaseMatching.parse(new Fields(Map.of("batchIds",List.of(3))),LIMITS,1));
        denied(400,()->PurchaseMatching.parse(new Fields(Map.of("batchIds",List.of(1,1L))),LIMITS,20_002));
    }
    @Test void splitBillNeedsExactFenForEachBatchAndTheWholeInvoice() {
        var input=parts(part(1,1),part(2,20_000L));
        assertEquals(List.of(new Allocation(1,1),new Allocation(2,20_000)),
            PurchaseMatching.parse(input,LIMITS,20_001));
        denied(409,()->PurchaseMatching.parse(input,LIMITS,20_000));
        denied(409,()->PurchaseMatching.parse(parts(part(1,10_002),part(2,9_999)),LIMITS,20_001));
        denied(409,()->PurchaseMatching.parse(parts(part(4,1)),LIMITS,1));
        for(Object bad:List.of(0,-1,1.5,"1",Long.MAX_VALUE))
            denied(400,()->PurchaseMatching.parse(parts(part(1,bad)),LIMITS,1));
    }
    @Test void ambiguousOrRepeatedAllocationsCannotChangeTheBalance() {
        denied(400,()->PurchaseMatching.parse(parts(part(1,1),part(1,2)),LIMITS,3));
        denied(400,()->PurchaseMatching.parse(parts(),LIMITS,1));
        denied(400,()->PurchaseMatching.parse(parts("1"),LIMITS,1));
        denied(400,()->PurchaseMatching.parse(new Fields(Map.of()),LIMITS,1));
        denied(400,()->PurchaseMatching.parse(new Fields(Map.of("batchIds",List.of(1),
            "allocations",List.of(part(1,1)))),LIMITS,1));
        denied(400,()->PurchaseMatching.parse(parts(Map.of("batchId",1,"amountCents",1,"state","settled")),LIMITS,1));
    }
    @Test void onlyEffectiveAllocationsUseTheBatchEvenAfterAnEqualValueExchange() {
        var links=List.of(new Share(1,1,"returned",8_000,8_000),new Share(2,1,"verified",2_500,2_500),
            new Share(3,1,"settled",5_000,0),new Share(4,1,"pending",1_500,1_500),
            new Share(5,1,"rejected",999,999));
        assertEquals(1,PurchaseMatching.available(10_000,links));
    }
    @Test void redAndReplacementInvoiceNumbersPreserveLeadingZeros() {
        for(String number:List.of("00112233","00000000000000554433"))
            assertEquals(number,PurchaseMatching.number(new Fields(Map.of("replacementNo",number)),"replacementNo"));
        for(String bad:List.of("1234567890","123456789012","1234567A","123456789012345678901"))
            denied(400,()->PurchaseMatching.number(new Fields(Map.of("invoiceNo",bad)),"invoiceNo"));
    }

    private static Map<String,Object> line(String name,Object qty,long cents) {
        return Map.of("name",name,"unit","千克","quantityMilli",qty,"amountCents",cents);
    }
    @Test void inboundValidatesTheCompleteReceiptAndRetainsThousandths() {
        var input=new Fields(Map.of("stockLines",List.of(line("番茄 ",1_005,9001),line("玉米",1L,999))));
        assertEquals(List.of(new Line("番茄","","千克",1_005,9001),new Line("玉米","","千克",1,999)),
            Line.parse(input,10_000));
        denied(409,()->Line.parse(input,9_999));
        denied(400,()->Line.parse(new Fields(Map.of("stockLines",
            List.of(line("番茄",1000,500),line(" 番茄 ",500,250)))),750));
        denied(400,()->Line.parse(new Fields(Map.of("stockLines",List.of())),1));
        denied(400,()->Line.parse(new Fields(Map.of("stockLines",List.of(line("番茄",0,10)))),10));
    }
    @Test void onlyPhysicalCountsAllowZeroAndNoActionAcceptsFractionalMilliunits() {
        var zero=new Fields(Map.of("quantityMilli",0));
        assertEquals(0,PurchaseStock.quantity(zero,true));
        denied(400,()->PurchaseStock.quantity(zero,false));
        assertEquals(1_000_000_000L,PurchaseStock.quantity(new Fields(Map.of("quantityMilli",1_000_000_000L)),false));
        for(Object bad:List.of(-1,"2",1.1,1_000_000_001L))
            denied(400,()->PurchaseStock.quantity(new Fields(Map.of("quantityMilli",bad)),true));
    }
    @Test void projectionsRequireTheOriginalSourceKindAndExactGrossValue() {
        var bill=new PurchasePortions("invoice",10_000,8_001);
        var proof=new PurchasePortions("receipt",20_000,8_001);
        assertTrue(bill.matches("invoice",10_000L));
        assertTrue(proof.matches("receipt",20_000L));
        assertFalse(bill.matches("receipt",10_000L));
        assertFalse(proof.matches("receipt",8_001L));
        assertFalse(bill.matches("invoice",9_999L));
        assertFalse(bill.matches("invoice",null));
        for(long amount:List.of(-1L,0L,10_000L,10_001L))
            assertFalse(new PurchasePortions("invoice",10_000,amount).matches("invoice",10_000L));
        assertTrue(bill.explanation().contains("80.01"));
        assertTrue(proof.explanation().contains("200.00"));
    }

    private static List<String> issues(boolean red,Long total,String evidence,String... flags) {
        var notes=Arrays.stream(flags).map(code->new FinanceReview.Note(code,"核对原件",1)).toList();
        List<FinanceReview.Evidence> values=evidence==null?List.of():List.of(new FinanceReview.Evidence(
            "红字金额",evidence,1,"价税合计（小写）-1234.56",1.0,1,List.of(0.1,0.1,0.9,0.2)));
        var facts=new FinanceReview.Facts("invoice","00112233",null,total,List.of(),values,notes,
            "OCR",1,null,null,null,null,null,null);
        var problems=new ArrayList<String>();
        PurchaseFiles.checkDirection(facts,123_456,red,problems);
        return problems;
    }
    @Test void creditEvidenceMustMatchTheRegisteredAmountAndDirection() {
        assertTrue(issues(true,null,"１，２３４．５６","credit_invoice").isEmpty());
        assertTrue(issues(false,123_456L,null).isEmpty());
        assertFalse(issues(true,123_456L,null).isEmpty());
        assertFalse(issues(false,null,"1234.56").isEmpty());
        assertFalse(issues(false,null,null,"credit_invoice").isEmpty());
        assertFalse(issues(true,null,"1234.56","void_invoice").isEmpty());
        for(String bad:List.of("1234.55","1234.561","金额缺失"))
            assertFalse(issues(true,null,bad,"credit_invoice").isEmpty());
    }
}
