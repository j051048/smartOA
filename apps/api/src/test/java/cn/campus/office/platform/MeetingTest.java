package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import java.util.zip.ZipInputStream;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.MeetingService.*;
import static cn.campus.office.platform.AnnouncementRules.*;
import static cn.campus.office.platform.MeetingWindow.*;

class MeetingTest {
    private static final LocalDateTime START=LocalDateTime.of(2028,2,29,9,0);
    private static final MeetingWindow WINDOW=new MeetingWindow(START,START.plusHours(1),START.minusMinutes(10),START.plusMinutes(20));
    private static Map<String,Object> form() {
        return new HashMap<>(Map.ofEntries(Map.entry("requestId","meeting_20280229"),Map.entry("title","  教研例会  "),
            Map.entry("place","报告厅"),Map.entry("note",""),Map.entry("start",START.toString()),
            Map.entry("end",WINDOW.end().toString()),Map.entry("opens",WINDOW.opens().toString()),
            Map.entry("closes",WINDOW.closes().toString()),Map.entry("unitIds",List.of(2)),
            Map.entry("userIds",List.of(1,3)),Map.entry("recipientIds",List.of(3,2,1))));
    }
    private static void fails(int status,Runnable operation) {
        assertEquals(status,assertThrows(OfficeError.class,operation::run).status);
    }
    @Test void publicationValidatesSharedRosterAndTime() {
        var meeting=Create.parse(form());
        assertEquals("教研例会",meeting.title());
        assertEquals(WINDOW,meeting.window());
        var directory=new Audience(List.of(new Unit(2,"教学部"),new Unit(4,"总务处")),
            List.of(new Person(1,"陈",2,"教学部"),new Person(2,"李",2,"教学部"),new Person(3,"王",4,"总务处")),"2028-02-29");
        assertEquals(directory.users(),meeting.roster().resolve(directory));
        var changed=new Audience(directory.units(),directory.users().subList(0,2),directory.today());
        fails(409,()->meeting.roster().resolve(changed));
    }
    @Test void rejectsUntrustedScheduleAndIdentityFields() {
        for(var entry:Map.<String,Object>of("place"," ","title","文".repeat(101),"note","字".repeat(2001),
            "opens","2028-02-29T09:01","start","2028-02-30T09:00","end","2028-02-29T09:19",
            "closes",START.toString(),"publisher",4,"recipientIds",List.of(2,2)).entrySet()) {
            var f=form(); f.put(entry.getKey(),entry.getValue());
            fails(400,()->Create.parse(f));
        }
        var f=form(); f.remove("note"); fails(400,()->Create.parse(f));
    }
    @Test void opensInclusivelyAndClosesExclusively() {
        var first=WINDOW.opens();
        var last=WINDOW.closes();
        assertEquals("upcoming",WINDOW.phase(first.minusSeconds(1)));
        assertEquals("open",WINDOW.phase(first));
        assertEquals("open",WINDOW.phase(last.minusSeconds(1)));
        assertEquals("closed",WINDOW.phase(last));
        assertEquals("pending",WINDOW.status(null,last.minusSeconds(1)));
        assertEquals("absent",WINDOW.status(null,last));
        assertEquals("present",WINDOW.status(first,last));
        assertEquals("present",WINDOW.status(START.plusSeconds(59),last));
        assertEquals("late",WINDOW.status(START.plusMinutes(1),last));
        assertEquals("late",WINDOW.status(last.minusSeconds(1),last));
        assertEquals("2028-02-29T09:00:00",stamp(START));
    }
    @Test void shortCodesNeverOutliveTheWindow() {
        fails(409,()->WINDOW.expires(WINDOW.opens().minusSeconds(1)));
        assertEquals(START.plusSeconds(90),WINDOW.expires(START));
        assertEquals(WINDOW.closes(),WINDOW.expires(WINDOW.closes().minusSeconds(1)));
        fails(409,()->WINDOW.expires(WINDOW.closes()));
        var w=new MeetingWindow(START,START.plusMinutes(1),START,START.plusMinutes(1));
        assertEquals(w.closes(),w.expires(START));
    }
    @Test void onlyAcceptsTheExpectedMeetingAndNoOtherFields() {
        var code=prefix(4)+"a".repeat(43);
        assertEquals(code,scan(4,Map.of("code",code)));
        fails(400,()->scan(5,Map.of("code",code)));
        fails(400,()->scan(4,Map.of("code",code,"userId",2)));
        fails(400,()->scan(4,Map.of("code",code,"signedAt",START.toString())));
        fails(400,()->scan(4,Map.of("code","https://example.com/")));
        fails(400,()->scan(4,Map.of("code",code+"a")));
        assertFalse(new MeetingCode(code,stamp(START),stamp(WINDOW.closes())).toString().contains(code));
    }
    @Test void exportIsTextSafeAndDoesNotExposeNotesOrCodes() throws Exception {
        var base=new Base(1,"HY-DEMO","=1+1 & <教学>","会议室","2028-02-29T09:00","2028-02-29T10:00",
            "2028-02-29T08:50","2028-02-29T09:20","李","教学部","2028-02-27T00:00:00Z",stamp(START),"open");
        var detail=new HostedDetail(new HostedRow(base,2,1,0,0,1),"额外说明",
            List.of(new Attendee(1,"=1+1","教学部","present",stamp(START)),new Attendee(2,"陈","教学部","pending",null)),null,new MeetingTasks.Extra(List.of(),null,List.of()));
        var sheets=new ArrayList<String>();
        try(var zip=new ZipInputStream(new ByteArrayInputStream(MeetingWorkbook.export(detail)))) {
            for(var e=zip.getNextEntry();e!=null;e=zip.getNextEntry())
                if(e.getName().contains("worksheets/")) sheets.add(new String(zip.readAllBytes(),StandardCharsets.UTF_8));
        }
        assertEquals(2,sheets.size());
        assertTrue(sheets.getFirst().contains("=1+1 &amp; &lt;教学&gt;"));
        assertTrue(sheets.getLast().contains("待签到"));
        assertTrue(sheets.getLast().contains("2028-02-29 09:00:00"));
        assertFalse(sheets.stream().anyMatch(s->s.contains("<f>") || s.contains("额外说明") || s.contains("campus-meeting")));
    }
}
