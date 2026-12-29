package cn.campus.office.platform;

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.RepairFlow.Role.*;

class RepairFlowTest {
    final RepairFlow start=new RepairFlow("new","",0,0,false);
    final RepairFlow assigned=start.apply(DISPATCH,"assign",0);
    final RepairFlow checking=assigned.apply(WORKER,"accept",0);
    final RepairFlow pricing=checking.apply(WORKER,"quote",48000);

    @Test void onlyAssignedWorkerCanStart() {
        assertTrue(start.todo(DISPATCH));
        assertFalse(start.todo(OWNER));
        assertFalse(start.todo(WORKER));
        assertTrue(assigned.todo(WORKER));
        assertFalse(assigned.todo(DISPATCH));
        assertTrue(assigned.apply(WORKER,"decline",0).todo(DISPATCH));
        assertThrows(OfficeError.class,()->assigned.apply(OWNER,"accept",0));
        assertThrows(OfficeError.class,()->assigned.apply(WORKER,"finish",0));
    }
    @Test void pauseRestoresSameApproval() {
        var paused=pricing.apply(DISPATCH,"pause",0);
        assertTrue(paused.todo(DISPATCH));
        assertTrue(paused.actions(WORKER).isEmpty());
        assertFalse(paused.todo(HEAD));
        assertEquals(pricing,paused.apply(DISPATCH,"resume",0));
        var fresh=paused.apply(DISPATCH,"assign",0);
        assertEquals(0,fresh.amount());
        assertEquals("assigned",fresh.state());
    }
    @Test void oldApprovalDoesNotCoverChangedCosts() {
        var first=pricing.apply(HEAD,"approve",0);
        var second=first.apply(WORKER,"quote",42000);
        assertEquals(2,second.quote());
        assertTrue(second.todo(HEAD));
        assertThrows(OfficeError.class,()->second.apply(WORKER,"finish",0));
        assertThrows(OfficeError.class,()->second.apply(OWNER,"approve",0));
        assertThrows(OfficeError.class,()->second.apply(DISPATCH,"approve",0));
        var approved=second.apply(HEAD,"approve",0);
        assertEquals(42000,approved.amount());
        var done=approved.apply(WORKER,"finish",0);
        assertTrue(done.todo(OWNER));
        assertEquals(approved,done.apply(OWNER,"rework",0));
        assertTrue(done.apply(OWNER,"confirm",0).apply(OWNER,"convert",0).todo(OWNER));
    }
    @Test void rejectedQuotesAndFreeWork() {
        var returned=pricing.apply(HEAD,"return",0);
        assertFalse(returned.todo(HEAD));
        assertThrows(OfficeError.class,()->returned.apply(WORKER,"finish",0));
        assertEquals(2,returned.apply(WORKER,"quote",42000).quote());
        var closed=returned.apply(WORKER,"free",0).apply(WORKER,"finish",0).apply(OWNER,"confirm",0);
        assertFalse(closed.todo(OWNER));
        assertEquals(0,closed.amount());
        assertThrows(OfficeError.class,()->closed.apply(OWNER,"convert",0));
        assertEquals("rejected",pricing.apply(HEAD,"terminate",0).state());
    }
    @Test void unavailableProviderStopsApprovalAndExecution() {
        for(String state:new String[]{"assigned","checking","pricing","returned","working"}) {
            var expired=new RepairFlow(state,"",2,42000,false);
            assertTrue(expired.todo(DISPATCH));
            assertFalse(expired.todo(HEAD));
            assertTrue(expired.actions(WORKER).isEmpty());
            assertTrue(expired.actions(DISPATCH).contains("assign"));
        }
    }
    @Test void moneyRequiresPositiveIntegerCentsWithinClaimRange() {
        for(long n:new long[]{0,-1,100000000000L})
            assertEquals(400,assertThrows(OfficeError.class,()->checking.apply(WORKER,"quote",n)).status);
    }
}
