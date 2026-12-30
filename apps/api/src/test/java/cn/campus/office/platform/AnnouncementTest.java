package cn.campus.office.platform;

import java.util.*;
import java.util.zip.ZipInputStream;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.AnnouncementRules.*;
import static cn.campus.office.platform.AnnouncementService.*;

class AnnouncementTest {
    private static final Audience DIRECTORY=new Audience(List.of(new Unit(2,"教学部"),new Unit(3,"财务处")),
        List.of(new Person(1,"陈",2,"教学部"),new Person(2,"李",2,"教学部"),new Person(3,"刘",3,"财务处")),"2028-02-29");
    private static Map<String,Object> form() {
        return new HashMap<>(Map.of("requestId","preview_20280229","title","  教研材料  ","body","请按时交齐",
            "due",DIRECTORY.today(),"unitIds",List.of(2),"userIds",List.of(3,1),"recipientIds",List.of(3,2,1)));
    }
    private static void error(int status,Runnable action) {
        assertEquals(status,assertThrows(OfficeError.class,action::run).status);
    }
    @Test void mergeDirectMembersAndPeopleOnceAndIgnoreOrder() {
        var f=form();
        var a=Publish.parse(f);
        assertEquals(DIRECTORY.users(),a.resolve(DIRECTORY));
        assertEquals("教研材料",a.title());
        f.put("userIds",List.of(1,3));
        f.put("recipientIds",List.of(1,2,3));
        assertEquals(a,Publish.parse(f));
        f.put("unitIds",List.of()); f.put("recipientIds",List.of(3,1));
        assertEquals(2,Publish.parse(f).resolve(DIRECTORY).size());
        f.put("userIds",List.of()); f.put("unitIds",List.of(2)); f.put("recipientIds",List.of(1,2));
        assertEquals(2,Publish.parse(f).resolve(DIRECTORY).size());
    }
    @Test void rejectStalePreviewOrUnknownDepartmentsAndPeople() {
        for(var name:List.of("unitIds","userIds","recipientIds")) {
            var f=form(); f.put(name,List.of(1,2,3,9));
            error(409,()->Publish.parse(f).resolve(DIRECTORY));
        }
        var f=form();
        f.put("recipientIds",List.of(1,3));
        error(409,()->Publish.parse(f).resolve(DIRECTORY));
    }
    @Test void validateDeadlinesAndText() {
        var f=form();
        for(var date:List.of("2028-02-28","2028-02-30","2027-02-29","28-04-01","2100-01-01")) {
            f.put("due",date);
            error(400,()->Publish.parse(f).resolve(DIRECTORY));
        }
        f.put("due","2099-12-31");
        f.put("title","教".repeat(100)); f.put("body","班".repeat(5000));
        Publish.parse(f).resolve(DIRECTORY);
        f.put("body","班".repeat(5001)); error(400,()->Publish.parse(f));
        f.put("body","    "); error(400,()->Publish.parse(f));
        f.put("body","材料"); f.put("title","班".repeat(101)); error(400,()->Publish.parse(f));
    }
    @Test void rejectExtraFieldsAndInvalidReminderIds() {
        var f=form(); f.put("publisher_id",6); error(400,()->Publish.parse(f));
        for(var ids:List.of(List.of(),List.of(2,2),List.of(1.5),List.of("1"),List.of(0))) {
            error(400,()->Reminder.parse(Map.of("requestId","alert_20280229","userIds",ids)));
        }
        assertEquals(List.of(1L,5L),Reminder.parse(Map.of("requestId","alert_20280229","userIds",List.of(5,1))).userIds());
    }
    @Test void enforceRoles() {
        for(String role:List.of("teacher","department_head","finance","school_leader","supervising_leader",
                                  "administrator","super_admin","vendor","repairer")) {
            var actor=new OfficeStore.Account(1,"test","甲",2,"教学部",List.of(role),true);
            if(Set.of("administrator","super_admin").contains(role)) manager(actor);
            else error(403,()->manager(actor));
            assertEquals(!actor.repairWorker() && !role.contains("admin"),eligible(actor));
            var disabled=new OfficeStore.Account(1,"test","甲",2,"教学部",List.of(role),false);
            assertFalse(eligible(disabled)); error(403,()->manager(disabled));
        }
    }
    @Test void pendingReportExcludesConfirmedRowsAndPreservesText() throws Exception {
        var date="2027-12-31T22:10:00Z";
        var row=new SentRow(1,"TZ-100000000001","=1+2 & <标题>","陈","行政","2028-01-01",date,false,2,1,1,0,null);
        var detail=new SentDetail(row,"正文",List.of(
            new Recipient(1,"已确认甲","教学部",date,date,0,null,true),
            new Recipient(2,"=SUM(2,3)","财务处",null,null,0,null,false)),List.of());
        for(boolean pending:List.of(true,false)) {
            var sheets=new HashMap<String,String>();
            try(var zip=new ZipInputStream(new ByteArrayInputStream(AnnouncementWorkbook.export(detail,pending)))) {
                for(var e=zip.getNextEntry();e!=null;e=zip.getNextEntry())
                    if(e.getName().contains("worksheets/")) sheets.put(e.getName(),new String(zip.readAllBytes(),StandardCharsets.UTF_8));
            }
            assertEquals(2,sheets.size());
            var summary=sheets.get("xl/worksheets/sheet1.xml");
            var items=sheets.get("xl/worksheets/sheet2.xml");
            assertTrue(summary.contains("=1+2 &amp; &lt;标题&gt;"));
            assertTrue(summary.contains("2028-01-01 06:10"));
            assertEquals(!pending,items.contains("已确认甲"));
            assertTrue(items.contains("=SUM(2,3)"));
            assertFalse(items.contains("<f>") || summary.contains("<f>"));
        }
    }
}
