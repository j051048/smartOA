package cn.campus.office.platform;

import java.util.*;
import java.time.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.LeaveFlow.*;

class LeaveFlowTest {
    private final LocalDateTime a=time("2028-02-28T18:00"),b=time("2028-03-01T10:00");
    private final LocalDateTime now=time("2028-02-29T14:30");
    private final Interval slot=new Interval(a,b);
    private final LeaveFlow pending=new LeaveFlow("pending",slot,null,false);
    private final LeaveFlow active=pending.apply(false,"approve",a,null,null);
    private final Schedule.Range range=Schedule.Range.parse("2028-02-27","2028-03-02");

    @Test void datesAndFieldsAreStrict() {
        for(var s:List.of("2027-02-29T14:00","2026-02-01T12:00Z","2028-01-01T24:00",
            "2028-01-01T12:00:01","2028-01-01 14:22","1999-12-31T23:59","2100-01-01T00:00"))
            assertThrows(OfficeError.class,()->time(s));
        assertThrows(OfficeError.class,()->new Interval(a,a));
        assertThrows(OfficeError.class,()->new Interval(b,a));
        var fields=new HashMap<String,Object>(Map.of("kind","事假","start",text(a),"end",text(b),"reason"," 核对 "));
        assertEquals("核对",Form.parse(new Fields(fields)).reason());
        for(var key:List.of("kind","reason","acknowledge")) {
            var bad=new HashMap<>(fields); bad.put(key,key.equals("kind")?"未知":" ");
            assertThrows(OfficeError.class,()->Form.parse(new Fields(bad)));
        }
    }
    @Test void halfOpenMinutes() {
        assertEquals(2400,slot.minutes());
        assertFalse(slot.intersects(b,b.plusHours(1)));
        assertFalse(slot.intersects(a.minusDays(1),a));
        assertTrue(slot.intersects(a.minusMinutes(1),a.plusMinutes(1)));
        assertTrue(slot.intersects(b.minusMinutes(1),b.plusDays(1)));
        assertTrue(slot.intersects(a.minusHours(1),b.plusHours(1)));
        assertTrue(slot.intersects(a.plusHours(1),b.minusHours(1)));
    }
    @Test void onlyAssigneeApprovesAndOwnerAmends() {
        assertFalse(pending.todo(true,now));
        assertTrue(pending.todo(false,now));
        assertThrows(OfficeError.class,()->pending.apply(true,"approve",now,null,null));
        assertThrows(OfficeError.class,()->pending.apply(false,"withdraw",now,null,null));
        var returned=pending.apply(false,"return",now,null,null);
        assertTrue(returned.todo(true,now));
        var change=new Interval(a.plusHours(1),b);
        assertEquals(change,returned.apply(true,"resubmit",now,change,null).period());
        assertTrue(returned.apply(true,"withdraw",now,null,null).actions(true,now).isEmpty());
        assertTrue(pending.calendar(7,1,"事假","",range).isEmpty());
        assertTrue(returned.calendar(7,1,"事假","",range).isEmpty());
    }
    @Test void splitCrossDayWithoutPhantomMidnight() {
        var days=active.calendar(7,2,"事假","",range);
        assertEquals(List.of("18:00","00:00","00:00"),days.stream().map(Schedule::start).toList());
        assertEquals(List.of("24:00","24:00","10:00"),days.stream().map(Schedule::end).toList());
        assertTrue(days.stream().allMatch(e->e.id()<0 && e.leaveId()==7 && !e.inTodo() && e.note().isEmpty()));
        assertEquals(3,days.stream().map(Schedule::id).distinct().count());
        var window=Schedule.Range.parse("2028-02-29","2028-02-29");
        assertEquals(days.get(1),active.calendar(7,2,"事假","",window).getFirst());
        var closed=active.apply(true,"report",now,null,time("2028-02-29T00:00")).apply(false,"confirm",now,null,null);
        assertEquals(1,closed.calendar(7,4,"事假","",range).size());
        assertTrue(closed.calendar(7,4,"事假","",window).isEmpty());
    }
    @Test void returnRequiresActualPastTimeAndConfirmation() {
        assertTrue(active.actions(true,a).isEmpty());
        assertFalse(active.todo(true,now));
        assertTrue(active.todo(true,b));
        for(var t:List.of(a,a.minusMinutes(1),now.plusMinutes(1)))
            assertThrows(OfficeError.class,()->active.apply(true,"report",now,null,t));
        var reporting=active.apply(true,"report",now,null,now);
        assertTrue(reporting.todo(false,now));
        assertEquals(b,reporting.effectiveEnd());
        assertThrows(OfficeError.class,()->reporting.apply(true,"confirm",now,null,null));
        var again=reporting.apply(false,"sendBack",now,null,null);
        assertTrue(again.todo(true,now));
        assertNull(again.actual());
        var closed=again.apply(true,"report",now,null,now).apply(false,"confirm",now,null,null);
        assertEquals(now,closed.effectiveEnd());
        assertTrue(closed.actions(false,now).isEmpty());
        assertTrue(closed.actions(true,now).isEmpty());
        assertEquals("done",closed.calendar(7,5,"事假","",range).getFirst().state());
        assertEquals("14:30",closed.calendar(7,5,"事假","",range).getLast().end());
        var late=active.apply(true,"report",b.plusDays(2),null,b.plusDays(1)).apply(false,"confirm",b.plusDays(2),null,null);
        assertEquals(b,late.effectiveEnd());
        assertEquals(b.plusDays(1),late.actual());
    }
}
