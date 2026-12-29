package cn.campus.office.platform;

import java.time.*;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.RepairFollowups.*;
import static cn.campus.office.platform.RepairFlow.Role.*;

class RepairFollowupsTest {
    private static final Instant START=Instant.parse("2026-12-01T12:34:56Z");
    private static final Duration DAY=Duration.ofDays(1);
    private static final RepairOfficial.Delivery NONE=RepairOfficial.Delivery.none();

    private static RepairOrders.Job job(String state,boolean available) {
        return new RepairOrders.Job(1,"WX",9,11,20,"申请人","部门","标题","地点","说明",12L,4,3,"外协",
            new RepairFlow(state,"",1,8290L,available),START,START.plusSeconds(3600),"",null,13,"负责人",0);
    }

    @Test void progressIsNotAQuoteOrAcceptanceAndCannotChangeThePrice() {
        for(String state:new String[]{"working","checking","returned"}) {
            var flow=job(state,true).flow();
            assertEquals(flow,flow.apply(WORKER,"progress",0));
            assertThrows(OfficeError.class,()->flow.apply(OWNER,"progress",0));
            assertThrows(OfficeError.class,()->job(state,false).flow().apply(WORKER,"progress",0));
        }
        for(String state:new String[]{"assigned","pricing","paused","accepting","closed","submitted"})
            assertThrows(OfficeError.class,()->job(state,true).flow().apply(WORKER,"progress",0));
    }

    @Test void reminderUsesCurrentResponsiblePerson() {
        assertEquals(12L,recipient(job("assigned",true)));
        assertEquals(13L,recipient(job("pricing",true)));
        assertEquals(11L,recipient(job("accepting",true)));
        assertNull(recipient(job("working",false)));
        assertNull(recipient(job("pricing",false)));
        assertNull(recipient(job("paused",true)));
        assertNull(recipient(job("draft",true)));
    }

    @Test void timeIsCountedFromOriginalStageIncludingProgressAndManualReminders() {
        var job=job("working",true);
        var at=START.plus(DAY);
        var pending=status(job,new Timing(4,START,false,null,null),true,DAY,NONE);
        assertEquals(at.toString(),pending.dueAt());
        assertFalse(pending.overdue(at.minusMillis(1)));
        assertTrue(pending.overdue(at));
        assertTrue(pending.canRemind());
        var completed=status(job,new Timing(4,START,false,START,at),true,DAY,NONE);
        assertFalse(completed.canRemind());
        assertEquals(2,completed.count());
        assertEquals(at.toString(),completed.lastAt());
        assertEquals(pending.dueAt(),completed.dueAt());
        assertFalse(status(job,null,true,DAY,NONE).overdue(at));
    }

    @Test void timeoutSecondsAreRestrictedToTheIsolatedPilot() {
        var env=new MockEnvironment().withProperty("campus.repair.test-seconds","3");
        assertEquals(DAY,timeout(env));
        env.setProperty("spring.datasource.url","jdbc:mysql://127.0.0.1:13316/campus_office?test=true");
        assertEquals(Duration.ofSeconds(3),timeout(env));
        env.setProperty("spring.datasource.url","jdbc:mysql://127.0.0.1:13306/campus_office?test=true");
        env.setProperty("campus.repair.timeout-hours","8");
        assertEquals(Duration.ofHours(8),timeout(env));
        env.setProperty("campus.repair.timeout-hours","0");
        assertThrows(IllegalArgumentException.class,()->timeout(env));
    }

    @Test void distinguishExpiringAssignmentFromSlowActiveWorker() {
        var at=new Timing(8,START,false,null,null);
        var slow=status(job("assigned",true),at,true,DAY,NONE);
        assertTrue(slow.overdue(START.plus(DAY)));
        assertFalse(slow.needsReassign());
        var lapsed=status(job("assigned",false),at,true,DAY,NONE);
        assertTrue(lapsed.needsReassign());
        assertFalse(lapsed.canRemind());
        assertFalse(status(job("closed",false),null,true,DAY,NONE).needsReassign());
    }
}
