package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static cn.campus.office.platform.FinanceReview.*;
import static cn.campus.office.platform.VoucherChanges.*;
import static org.junit.jupiter.api.Assertions.*;

class VoucherChangesTest {
    static final List<Double> BOX=List.of(.1,.1,.8,.18);
    static Facts facts(String kind) {
        boolean invoice=kind.equals("invoice");
        var l=new Line("资料", "2",10000L,20000L,1,"资料 2 100.00 200.00",.94,3,BOX,"100.00",
            invoice?2600L:null,invoice?"13":null);
        var proof=new Evidence("票据号码","00123456",1,"原文 00123456",1,2,BOX);
        return new Facts(kind,"00123456",null,invoice?22600L:20000L,List.of(l),List.of(proof),
            List.of(new Note("low_confidence","需核对",1)),"PDFium",1,null,invoice?20000L:null,invoice?2600L:null,
            "2026-12-01",null,null);
    }
    private Set<String> codes(Facts facts) {
        var values=new HashSet<String>();
        for(var note:facts.issues()) values.add(note.code());
        return values;
    }
    @Test void recomputeDecimalLineAndTaxWithoutChangingEvidence() {
        var raw=facts("invoice");
        var wrong=apply(raw,List.of(new Field("quantity",0,"3"),new Field("taxRate",0,"6"),
            new Field("amountCents",0,"20000"),new Field("taxCents",0,"2600"),
            new Field("totalCents",null,"20100"))).facts();
        assertTrue(codes(wrong).containsAll(Set.of("line_amount_mismatch","tax_sum_mismatch","line_tax_mismatch")));
        assertTrue(wrong.issues().stream().anyMatch(n->n.code().equals("line_amount_mismatch")
            && n.message().contains("300.00 元") && n.message().contains("200.00 元")));
        assertTrue(wrong.issues().stream().anyMatch(n->n.code().equals("line_tax_mismatch")
            && n.message().contains("12.00 元") && n.message().contains("26.00 元")));
        var fixed=apply(wrong,List.of(new Field("quantity",0,"2"),new Field("taxRate",0,"13"),
            new Field("totalCents",null,"22600")));
        assertEquals(Set.of("low_confidence"),codes(fixed.facts()));
        assertEquals(raw.lines().getFirst().evidence(),fixed.facts().lines().getFirst().evidence());
        assertEquals(raw.evidence(),fixed.facts().evidence());
        assertEquals("20100",fixed.changes().getLast().before());
        assertEquals(22600,raw.totalCents());
    }
    @Test void deriveAtFullPrecisionBeforeRoundingAndKeepDocumentTotalsIndependent() {
        var raw=facts("invoice");
        var applied=apply(raw,List.of(new Field("taxRate",0,"10"),new Field("quantity",0,"3"),
            new Field("unitPrice",0,"0.015")));
        var row=applied.facts().lines().getFirst();
        assertEquals(2,row.unitPriceCents());
        assertEquals(5,row.amountCents()); // 3 * 0.015 = 0.045 yuan
        assertEquals(1,row.taxCents()); // 0.5 fen
        assertEquals(raw.totalCents(),applied.facts().totalCents());
        assertTrue(applied.changes().contains(new Delta("amountCents",0,"20000","5")));
        assertTrue(applied.changes().contains(new Delta("taxCents",0,"2600","1")));
        assertTrue(codes(applied.facts()).containsAll(Set.of("lines_total_mismatch","lines_tax_mismatch")));
        var override=apply(applied.facts(),List.of(new Field("amountCents",0,"74"),
            new Field("quantity",0,"2"))).facts();
        assertEquals(74,override.lines().getFirst().amountCents());
        assertEquals(7,override.lines().getFirst().taxCents());
        assertTrue(codes(override).contains("line_amount_mismatch"));
    }
    @Test void emptyDocumentMayBeFilledButNeverProducesOcrEvidence() {
        var mapper=new tools.jackson.databind.ObjectMapper();
        for(String kind:List.of("invoice","receipt")) {
            var empty=new Facts(kind,null,null,null,List.of(),List.of(),List.of(
                new Note("missing_rows","未识别明细",null),new Note("no_text","无文字",null)),
                "OCR",2,null,null,null,null,null,null);
            var applied=apply(empty,List.of(new Field("unitPrice",0,"1000"),new Field("addLine",0,"耗材"),
                new Field("quantity",0,"2"),new Field("totalCents",null,"200000")));
            var edited=mapper.readValue(mapper.writeValueAsString(applied.facts()),Facts.class);
            assertEquals(applied.facts(),edited);
            assertTrue(edited.validEdited());
            assertFalse(edited.valid());
            assertFalse(new PreflightEngine.Extraction(edited,null,2,"OCR",null).valid(kind,new byte[32]));
            assertEquals(200000L,edited.lines().getFirst().amountCents());
            assertNull(edited.lines().getFirst().taxCents());
            assertNull(edited.lines().getFirst().sourcePage());
            assertTrue(edited.lines().getFirst().box().isEmpty());
            assertTrue(edited.evidence().isEmpty());
            assertTrue(codes(edited).containsAll(Set.of("manual_lines","no_text")));
            assertFalse(codes(edited).contains("missing_rows"));
            var result=evaluate(200000,100000,List.of(new Source(1,"a",kind,"ready",null,null,false,edited)),List.of());
            assertTrue(result.issues().stream().anyMatch(i->i.code().equals("unit_price_at_or_above_limit") && i.page()==null));
            var cleared=apply(edited,List.of(new Field("deleteLine",0,null)));
            assertTrue(cleared.facts().lines().isEmpty());
            assertTrue(codes(cleared.facts()).contains("missing_rows"));
            assertFalse(codes(cleared.facts()).contains("manual_lines"));
            assertTrue(cleared.changes().contains(new Delta("deleteLine",0,"耗材",null)));
            assertTrue(cleared.changes().contains(new Delta("amountCents",0,"200000",null)));
        }
    }
    @Test void useBaseIndicesAndValidateEveryOperationBeforePersisting() {
        var original=facts("receipt");
        var two=apply(original,List.of(new Field("addLine",1,"笔"),new Field("quantity",1,"3"),
            new Field("unitPrice",1,"2.55"))).facts();
        var updated=apply(two,List.of(new Field("amountCents",2,"123"),new Field("addLine",2,"尺"),
            new Field("quantity",1,"4"),new Field("deleteLine",0,null))).facts();
        assertEquals(List.of("笔","尺"),updated.lines().stream().map(Line::name).toList());
        assertEquals(List.of(1020L,123L),updated.lines().stream().map(Line::amountCents).toList());
        assertTrue(codes(updated).contains("missing_quantity"));
        assertTrue(updated.issues().stream().allMatch(n->n.page()==null || n.page()>0));
        assertEquals(2,two.lines().size());
        var add=new Field("addLine",1,"标签");
        var remove=new Field("deleteLine",0,null);
        var amount=new Field("amountCents",1,"20");
        for(var invalid:List.of(List.of(add),List.of(remove,new Field("quantity",0,"1")),
            List.of(new Field("deleteLine",0,"1")),List.of(new Field("deleteLine",1,null)),
            List.of(new Field("addLine",0,"冲突")),List.of(new Field("addLine",1,null),amount),
            List.of(new Field("addLine",2,"间隔"),new Field("amountCents",2,"10")),
            List.of(add,amount,new Field("name",1,"冲突")),List.of(add,amount,new Field("taxRate",1,"3")),
            List.of(new Field("quantity",0,"9999999999999999"),new Field("unitPrice",0,"9999999999.99"))))
            assertThrows(OfficeError.class,()->apply(original,invalid));
    }
    @Test void roundingAndEmptyAmountAreNotZero() {
        var value=apply(facts("receipt"),List.of(new Field("unitPrice",0,"0.005"),new Field("amountCents",0,"1"),
            new Field("totalCents",null,"1"))).facts();
        assertEquals(1,value.lines().getFirst().unitPriceCents());
        assertFalse(codes(value).contains("line_amount_mismatch"));
        var without=apply(value,List.of(new Field("amountCents",0,null))).facts();
        assertTrue(codes(without).contains("missing_line_amount"));
        assertFalse(codes(apply(without,List.of(new Field("amountCents",0,"1"))).facts()).contains("missing_line_amount"));
    }
    @Test void digitalInvoiceKeepsPrecisePriceAndClearsOldCodeWithHistory() {
        var old=apply(facts("invoice"),List.of(new Field("invoiceCode",null,"0123456789"))).facts();
        var updated=apply(old,List.of(new Field("number",null,"26900000001234567891"),
            new Field("unitPrice",0,"2475.24752475248"),new Field("quantity",0,"1"),new Field("amountCents",0,"247525")));
        var line=updated.facts().lines().getFirst();
        assertNull(updated.facts().invoiceCode());
        assertEquals("0123456789",updated.changes().getLast().before());
        assertEquals("2475.24752475248",line.unitPrice());
        assertEquals(247525,line.unitPriceCents());
        assertFalse(codes(updated.facts()).contains("line_amount_mismatch"));
        assertFalse(codes(updated.facts()).contains("price_precision"));
        var wrong=apply(updated.facts(),List.of(new Field("amountCents",0,"247524"))).facts();
        assertTrue(codes(wrong).containsAll(Set.of("line_amount_mismatch","price_precision")));
        assertThrows(OfficeError.class,()->apply(updated.facts(),List.of(new Field("invoiceCode",null,"0123456789"))));
    }
    @Test void rejectsUnsupportedChangesAndInvalidPrecision() {
        for(var f:List.of(new Field("invoiceCode",null,"abcd"),new Field("quantity",1,"2"),
            new Field("unitPrice",0,"1.00000000000000001"),new Field("unitPrice",0,"1e5"),new Field("quantity",0,"0"),
            new Field("date",null,"2025-02-29"),new Field("unitPrice",0,"100"),new Field("taxRate",0,"101"),
            new Field("name",0,null),new Field("amountCents",0,"-10")))
            assertThrows(OfficeError.class,()->apply(facts("invoice"),List.of(f)));
        assertThrows(OfficeError.class,()->apply(facts("receipt"),List.of(new Field("taxCents",null,"500"))));
    }
    @Test void validateShapeAndDuplicatesWithoutAcceptingIdentityOrCoordinates() {
        var row=Map.of("lineIndex",0,"field","quantity","value","1");
        var body=new HashMap<>(Map.<String,Object>of("attachmentId",4,"sourceToken","token","baseVersion",0,
            "reason","对照原件","changes",List.of(row)));
        assertEquals("1",parse(body,true).changes().getFirst().value());
        body.put("changes",List.of(row,row));
        assertThrows(OfficeError.class,()->parse(body,true));
        body.put("changes",List.of(Map.of("field","box","lineIndex",0,"value","text")));
        assertThrows(OfficeError.class,()->parse(body,true));
        body.put("changes",List.of(row)); body.put("reason","");
        assertEquals("",parse(body,false).reason());
        assertThrows(OfficeError.class,()->parse(body,true));
        body.put("actorId",6);
        assertThrows(OfficeError.class,()->parse(body,false));
    }
}
