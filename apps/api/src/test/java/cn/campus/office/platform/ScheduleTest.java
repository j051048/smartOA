package cn.campus.office.platform;

import java.time.LocalDate;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class ScheduleTest {
    private static Map<String,Object> form() {
        return new HashMap<>(Map.of("requestId","demo_session_1","title","  备课  ","date","2028-02-29",
            "start","08:40","end","09:00","place","","note","","inTodo",false));
    }
    private static Schedule row(String state) {
        return new Schedule(2,3,"2028-02-29","08:40","09:00","备课","","",true,state,"2026-01-01T00:00:00Z",null);
    }
    private static void expect(int status,Runnable action) {
        assertEquals(status,assertThrows(OfficeError.class,action::run).status);
    }
    private static void bad(String key,Object value) {
        var body=form();
        body.put(key,value);
        expect(400,()->Schedule.Create.parse(body));
    }

    @Test void inclusiveRangeAndCalendarBounds() {
        assertEquals(LocalDate.of(2027,1,31),Schedule.Range.parse("2026-12-01","2027-01-31").to());
        assertEquals(LocalDate.of(2000,2,29),Schedule.Range.parse("2000-02-29","2000-02-29").from());
        expect(400,()->Schedule.Range.parse("2026-12-01","2027-02-01"));
        expect(400,()->Schedule.Range.parse("2026-12-01","2026-11-30"));
        for(String date:List.of("1999-12-31","2100-01-01","2026-02-29","2026-2-01","2026-04-31","2026-01-01 "))
            bad("date",date);
    }
    @Test void sameDayAndStrictMinutePrecision() {
        for(String time:List.of("9:00","24:00","08:60","09:00:00","00:00","08:40"," 09:00"))
            bad("end",time);
        var body=form();
        body.put("start","00:00");body.put("end","23:59");
        assertEquals("00:00",Schedule.Create.parse(body).input().start());
        bad("start","20:00");
    }
    @Test void exactFieldTypesAndOwnerBoundaries() {
        for(String name:List.of("place","note","title","start","end","date","requestId","inTodo")) {
            var missing=form();
            missing.remove(name);
            expect(400,()->Schedule.Create.parse(missing));
            bad(name,null);
            bad(name,1);
        }
        bad("inTodo","true");
        bad("ownerId",1);bad("schoolId",1);bad("version",1);bad("state","open");
        bad("requestId","short");bad("requestId","012345678901#");
        bad("title","   ");bad("note","\0");
        bad("title","课".repeat(81));bad("place","室".repeat(101));bad("note","字".repeat(501));
        var body=form();
        body.put("title","📅".repeat(80));
        assertEquals("📅".repeat(80),Schedule.Create.parse(body).input().title());
    }
    @Test void editsRequireVersionsAndKeepCreationKeySeparate() {
        var body=form();
        var create=Schedule.Create.parse(body);
        assertEquals("备课",create.input().title());
        assertFalse(create.input().inTodo());
        body.put("version",3);
        expect(400,()->Schedule.Edit.parse(body));
        body.remove("requestId");
        var edit=Schedule.Edit.parse(body);
        assertEquals(create.input(),edit.input());
        row("open").checkEdit(edit);
        expect(409,()->row("open").checkEdit(new Schedule.Edit(2,edit.input())));
        expect(409,()->row("done").checkEdit(edit));
        expect(409,()->row("cancelled").checkEdit(edit));
    }
    @Test void completionCanBeReversedButCancellationIsFinal() {
        for(var v:List.of(-1,0,1.1,"3",true))
            expect(400,()->Schedule.Change.parse(Map.of("version",v,"state","done")));
        expect(400,()->Schedule.Change.parse(Map.of("version",3,"state","removed")));
        expect(400,()->Schedule.Change.parse(Map.of("version",3,"state","done","title","改名")));
        for(String state:List.of("open","done","cancelled")) {
            var change=Schedule.Change.parse(Map.of("version",3,"state",state));
            expect(409,()->row("cancelled").checkChange(change));
            expect(409,()->row(state).checkChange(change));
            expect(409,()->row("open").checkChange(new Schedule.Change(2,state)));
            if(!state.equals("done")) row("done").checkChange(change);
            if(!state.equals("open")) row("open").checkChange(change);
        }
    }
}
