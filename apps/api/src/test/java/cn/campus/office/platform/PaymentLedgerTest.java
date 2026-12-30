package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.PaymentLedger.balanced;

class PaymentLedgerTest {
    @Test void inFlightIsDistinctFromMismatch() {
        for(var state:List.of("waiting","pending","ready")) {
            assertTrue(balanced(state,12850,0,0));
            assertFalse(balanced(state,12850,12850,0));
        }
        assertTrue(balanced("paid",12850,12850,0));
        assertFalse(balanced("paid",12850,12850,12850));
        assertTrue(balanced("posted",12850,12850,12850));
        assertFalse(balanced("posted",12850,12849,12850));
        assertFalse(balanced("posted",12850,12850,12851));
        assertFalse(balanced("posted",12850,25700,25700));
    }
    @Test void reversalLeavesBothLedgersUntouchedUntilApproved() {
        assertTrue(balanced("reversing",12850,12850,12850));
        assertTrue(balanced("reversing",12850,12850,0));
        assertFalse(balanced("reversing",12850,0,0));
        assertFalse(balanced("reversing",12850,12850,1));
        assertFalse(balanced("waiting",12850,0,12850));
    }
    @Test void exactBankObservationMustBeProvidedInIntegerCents() {
        for(Object raw:List.of(-1,0,"12850",128.50,true)) {
            var err=assertThrows(OfficeError.class,()->PaymentService.matchedAmount(new Fields(Map.of("bankAmountCents",raw)),12850));
            assertEquals(400,err.status);
        }
        assertEquals(409,assertThrows(OfficeError.class,()->PaymentService.matchedAmount(new Fields(Map.of("bankAmountCents",12849)),12850)).status);
        assertEquals(12850,PaymentService.matchedAmount(new Fields(Map.of("bankAmountCents",12850L)),12850));
    }
    @Test void localBusinessDateIsStrictAndNeverPrecedesEvidence() {
        var today=LocalDate.now(ZoneId.of("Asia/Shanghai"));
        for(String value:List.of("2025-02-29","2026-01-01Z",today.plusDays(1).toString(),today.minusDays(1).toString()))
            assertThrows(OfficeError.class,()->PaymentService.date(new Fields(Map.of("d",value)),"d",today));
        assertEquals(today,PaymentService.date(new Fields(Map.of("d",today.toString())),"d",today));
    }
}
