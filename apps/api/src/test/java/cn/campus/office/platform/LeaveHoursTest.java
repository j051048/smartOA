package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.LeaveFlow.*;

class LeaveHoursTest {
    @Test void calendarOverridesAndPartialReturn() {
        var period=new Interval(time("2025-06-05T14:00"),time("2025-06-09T12:00"));
        var sat=LocalDate.parse("2025-06-07");
        var days=Map.of(sat.minusDays(1),false,sat,true);
        var result=LeaveHours.calculate(period,days);
        assertEquals(960,result.minutes());
        assertEquals(2,result.skippedDays());
        assertEquals(600,result.slices().stream().mapToInt(s->LeaveHours.workOn(s.date(),period.start(),time("2025-06-07T16:00"))).sum());
        assertEquals(480,LeaveHours.workOn(sat,period.start(),period.end()));
    }
    @Test void halfOpenBoundariesAndFiscalYears() {
        var result=LeaveHours.calculate(new Interval(time("2025-12-31T17:59"),time("2026-01-01T08:01")),Map.of());
        assertEquals(1,result.minutes(2025));
        assertEquals(1,result.minutes(2026));
        assertEquals(0,LeaveHours.legacy(time("2026-01-01T12:00"),time("2026-01-01T14:00")));
        assertEquals(0,LeaveHours.legacy(time("2026-01-01T18:00"),time("2026-01-02T08:00")));
    }
    @Test void yearsOfLegacyRowsMatchDailyComputation() {
        var start=time("2027-01-01T10:12");
        for(int n=1;n<=750;n+=3) {
            var interval=new Interval(start,start.plusDays(n).plusHours(4));
            assertEquals(LeaveHours.calculate(interval,Map.of()).minutes(),LeaveHours.legacy(start,interval.end()));
        }
    }
    @Test void inclusiveApprovalAndProofThresholds() {
        var rule=new LeaveHours.Rule("病假",null,60,120,480);
        assertFalse(rule.proof(59));
        assertTrue(rule.proof(60));
        assertEquals(List.of(1),rule.stages(119));
        assertEquals(List.of(1,3),rule.stages(120));
        assertEquals(List.of(1,3,4),rule.stages(480));
    }
}
