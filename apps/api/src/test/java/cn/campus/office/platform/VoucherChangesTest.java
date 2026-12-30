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
