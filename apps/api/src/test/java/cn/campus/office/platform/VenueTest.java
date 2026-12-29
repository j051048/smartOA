package cn.campus.office.platform;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.VenueRules.*;

class VenueTest {
    private static final LocalDateTime MON=LocalDateTime.of(2027,1,4,0,0);
    private static final Venue ROOM=new Venue(1,1,"行政楼 302","三楼",36,"",true,List.of(
        new Hours(List.of(1),"08:00","10:00"),new Hours(List.of(1),"10:00","12:00"),
        new Hours(List.of(1),"13:00","24:00"),new Hours(List.of(2),"00:00","08:00")));
    private static Slot slot(int start,int end) { return new Slot(1,MON.plusHours(start),MON.plusHours(end),18); }
    private static void bad(Runnable work) {
        assertEquals(400,assertThrows(OfficeError.class,work::run).status);
    }
    @Test void splitsLunchAndMergesAdjacentHours() {
        assertEquals(List.of(new Period("08:00","12:00"),new Period("13:00","24:00")),ROOM.open(1));
        assertTrue(ROOM.covers(slot(8,12)));
        assertFalse(ROOM.covers(slot(11,14)));
        assertFalse(ROOM.covers(slot(7,9)));
        assertFalse(ROOM.covers(slot(49,50)));
    }
    @Test void midnightOnlyUsesFollowingDayWhenNeeded() {
        assertTrue(ROOM.covers(slot(21,24)));
        assertTrue(ROOM.covers(slot(22,32)));
        assertFalse(ROOM.covers(slot(22,33)));
        assertEquals(new Period("23:00","24:00"),clip(MON.toLocalDate(),MON.plusHours(23),MON.plusHours(26)));
        assertEquals(new Period("00:00","02:00"),clip(MON.toLocalDate().plusDays(1),MON.plusHours(23),MON.plusHours(26)));
    }
    @Test void availabilityClipsPastAndOccupiedSegments() {
        var busy=List.of(new Period("08:00","09:00"),new Period("10:00","11:30"),new Period("14:00","15:30"));
        assertEquals(List.of(new Period("09:30","10:00"),new Period("11:30","12:00"),
            new Period("13:00","14:00"),new Period("15:30","24:00")),subtract(ROOM.open(1),busy,"09:30"));
        assertTrue(subtract(ROOM.open(1),busy,"24:00").isEmpty());
        assertTrue(subtract(ROOM.open(1),List.of(new Period("00:00","24:00")),"00:00").isEmpty());
    }
    @Test void rejectsAmbiguousWeekdaysAndHours() {
        for(var days:List.of(List.of(),List.of(1,1),List.of(0),List.of(8),List.of("1")))
            bad(()->Hours.parse(Map.of("days",days,"start","09:00","end","10:00")));
        for(var end:List.of("8:00","24:01","12:60","08:00","09:00"))
            bad(()->Hours.parse(Map.of("days",List.of(1),"start","09:00","end",end)));
        var badOverlap=new Venue(1,1,"教室","东楼",20,"",true,List.of(
            new Hours(List.of(1,2),"08:00","12:00"),new Hours(List.of(2,3),"11:59","14:00")));
        bad(()->badOverlap.open(2));
    }
    @Test void validatesCapacityAndDuration() {
        bad(()->slot(12,12)); bad(()->slot(12,11)); bad(()->slot(0,169));
        assertTrue(slot(14,15).issue(ROOM,MON.plusHours(14)).isEmpty());
        assertFalse(slot(14,15).issue(ROOM,MON.plusHours(14).plusMinutes(1)).isEmpty());
        assertFalse(new Slot(1,MON.plusHours(14),MON.plusHours(15),37).issue(ROOM,MON).isEmpty());
        bad(()->count(new Fields(Map.of("people",0)),"people"));
        bad(()->count(new Fields(Map.of("people",10001)),"people"));
    }
    @Test void naturalExpiryIsHalfOpenAndKeepsHistory() {
        var period=slot(14,15);
        assertEquals("pending",state("pending",period,period.start()));
        assertEquals("expired",state("pending",period,period.start().plusMinutes(1)));
        assertEquals("expired",state("returned",period,period.end()));
        assertEquals("approved",state("approved",period,period.end().minusMinutes(1)));
        assertEquals("completed",state("approved",period,period.end()));
        assertEquals("cancelled",state("cancelled",period,period.end()));
    }
    @Test void separatesOwnerApprovalAndLinkedCancellation() {
        var s=MON.plusHours(2);
        assertEquals(List.of("cancel"),actions("pending",false,true,false,s,MON));
        assertTrue(actions("pending",true,false,false,s,MON).contains("approve"));
        assertFalse(actions("pending",true,true,false,s,MON).contains("approve"));
        assertTrue(actions("approved",false,false,false,s,MON).isEmpty());
        assertTrue(actions("approved",false,true,true,s,MON).isEmpty());
        assertTrue(actions("approved",true,false,true,s,s).isEmpty());
        assertTrue(actions("approved",true,false,true,s,MON).contains("cancel"));
        assertEquals(List.of("resubmit","cancel"),actions("returned",false,true,false,s,MON));
    }
}
