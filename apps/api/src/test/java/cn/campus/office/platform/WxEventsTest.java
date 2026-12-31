package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import static org.junit.jupiter.api.Assertions.*;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.RepairOrders.Job;

class WxEventsTest {
    private static Account user(long id,long unit,String role) {
        return new Account(id,"u"+id,"姓名",unit,"部门",List.of(role),true);
    }
    private final Account teacher=user(1,10,"teacher");
    private final Account head=user(2,10,"department_head");
    private final Account worker=user(3,30,"vendor");

    @Test void workflowsTargetOtherParticipantsWithShortNonPersonalLabels() {
        var sent=new ArrayList<String>();
        var store=new OfficeStore(new JdbcTemplate()) {
            @Override List<Account> accounts(Long id) {
                return List.of(teacher,head,worker).stream().filter(a->a.id()==id).toList();
            }
        };
        var inbox=new WxInbox(store,null) {
            @Override void addAll(Collection<Long> recipients,String module,long id,String key,String kind,
                                  String title,String summary) {
                assertTrue(key.matches("[A-Za-z0-9_-]{1,80}"));
                for(String s:List.of(title,summary)) {
                    assertTrue(!s.isBlank() && s.length()<=20);
                    assertFalse(s.contains("姓名") || s.contains("秘密"));
                }
                for(long user:recipients) sent.add(user+" "+module+" "+key+" "+kind);
            }
        };
        var deliveries=new ArrayList<String>();
        var official=new RepairOfficial(store,null,null) {
            @Override void enqueue(long repair,String key) { deliveries.add(repair+" "+key); }
        };
        var events=new WxEvents(store,inbox,null,official,null);
        var admin=user(4,10,"administrator");
        events.claim(2,7,1,"pending");
        events.claim(1,7,1,"progress");
        events.claim(1,7,2,"rejected");
        events.claim(1,8,4,"archived");
        events.leave(leave("closing",5,false),teacher,"report");
        events.leave(leave("approved",6,true),head,"sendBack");
        events.repair(job(5,5,3,"assigned",true),admin,"assign");
        events.repair(job(9,5,3,"accepting",true),worker,"finish");
        events.repair(job(10,5,3,"pricing",true),worker,"quote");
        assertEquals(List.of("42 WORKER-5-5"),deliveries);
        events.booking(admin,10,1,"create"); // Direct reservation on meeting creation.
        var people=List.of(new AnnouncementRules.Person(1,"姓名",10,"秘密部门"));
        events.announcement(11,people);
        events.remind(11,Map.of(1L,2,2L,1));
        events.meeting(12,people);
        assertEquals(List.of("2 claim pending-1 todo","1 claim progress-1 progress","1 claim rejected-2 todo",
            "1 claim archived-4 progress","2 leave leave-5 todo","1 leave leave-6 todo",
            "1 repair OWNER-0-5 progress","3 repair WORKER-5-5 todo","1 repair OWNER-0-9 todo",
            "1 repair OWNER-0-10 progress","2 repair HEAD-0-10 todo",
            "1 announcement receipt-0 todo","2 announcement receipt-1 todo","1 announcement receipt-2 todo",
            "1 meeting invite todo"),sent);
        var disabled=new Account(1,"u","姓名",10,"部门",List.of("teacher"),false);
        assertFalse(events.visible(disabled,"repair",42,"OWNER-0-9","todo"));
        assertFalse(events.visible(admin,"announcement",11,"receipt-0","todo"));
        assertFalse(events.visible(worker,"meeting",12,"invite","todo"));
    }

    private static Job job(int version,int since,long provider,String state,boolean active) {
        return new Job(42,"WX",version,1,10,"申请人","部门","标题","地点","说明",provider,1,since,"维修方",
            new RepairFlow(state,"",1,100,active),Instant.EPOCH,Instant.EPOCH,"",null,2,"审批人",0);
    }

    @Test void workerMessagesAreScopedToTheOriginalAssignment() {
        var current=job(5,5,3,"assigned",true);
        assertTrue(WxEvents.repairVisible(current,worker,"WORKER-5-5",true));
        assertFalse(WxEvents.repairVisible(current,worker,"WORKER-2-3",false));
        assertFalse(WxEvents.repairVisible(current,user(3,30,"administrator"),"WORKER-5-5",false));
        assertFalse(WxEvents.repairVisible(job(6,6,4,"assigned",true),worker,"WORKER-5-5",false));
        assertFalse(WxEvents.repairVisible(job(5,5,3,"assigned",false),worker,"WORKER-5-5",true));
        // A different task for the same worker must not revive the previous prompt.
        var accepted=job(6,5,3,"checking",true);
        assertFalse(WxEvents.repairVisible(accepted,worker,"WORKER-5-5",true));
        assertTrue(WxEvents.repairVisible(current,worker,"WORKER-5-5-remind-auto",true));
        assertTrue(WxEvents.repairVisible(current,worker,"WORKER-5-5-remind-manual",true));
        assertFalse(WxEvents.repairVisible(accepted,worker,"WORKER-5-5-remind-auto",true));
        assertFalse(WxEvents.repairVisible(current,worker,"WORKER-2-5-remind-auto",true));
        var admin=user(4,10,"administrator");
        assertTrue(WxEvents.repairVisible(current,admin,"DISPATCH-0-5-remind-auto",true));
        assertFalse(WxEvents.repairVisible(accepted,admin,"DISPATCH-0-5-remind-auto",true));
    }

    @Test void onlyCurrentDepartmentReviewersCanReceiveLiveQuotes() {
        var quote=job(7,5,3,"pricing",true);
        assertTrue(WxEvents.repairVisible(quote,head,"HEAD-0-7",true));
        assertTrue(WxEvents.repairVisible(quote,head,"HEAD-0-7-flow-48",true));
        assertFalse(WxEvents.repairVisible(quote,head,"HEAD-0-6-flow-48",true));
        assertFalse(WxEvents.repairVisible(quote,user(4,10,"department_head"),"HEAD-0-7-flow-48",true));
        assertFalse(WxEvents.repairVisible(quote,user(4,10,"department_head"),"HEAD-0-7",true));
        assertFalse(WxEvents.repairVisible(quote,user(2,11,"department_head"),"HEAD-0-7",true));
        assertFalse(WxEvents.repairVisible(quote,user(1,10,"department_head"),"HEAD-0-7",true));
        assertFalse(WxEvents.repairVisible(job(7,5,3,"pricing",false),head,"HEAD-0-7",true));
        assertTrue(WxEvents.repairVisible(quote,teacher,"OWNER-0-6",false));
        assertFalse(WxEvents.repairVisible(quote,teacher,"OWNER-0-6",true));
    }

    private static LeaveService.Request leave(String state,int version,boolean returned) {
        var start=LocalDateTime.of(2030,1,1,8,0);
        var flow=new LeaveFlow(state,new LeaveFlow.Interval(start,start.plusHours(8)),null,returned);
        return new LeaveService.Request(10,"QJ",version,1,1,10,2,"申请人","部门","审批人","事假",flow,"","",0,1,null,0);
    }

    @Test void leaveAndReturnReportsDoNotReactivateOlderPrompts() {
        var closing=leave("closing",5,false);
        assertTrue(WxEvents.leaveVisible(closing,head,"leave-5",true));
        assertTrue(WxEvents.leaveVisible(closing,head,"leave-5-flow-32",true));
        assertFalse(WxEvents.leaveVisible(closing,head,"leave-4-flow-32",true));
        assertFalse(WxEvents.leaveVisible(closing,user(4,10,"department_head"),"leave-5-flow-32",true));
        assertFalse(WxEvents.leaveVisible(closing,head,"leave-1",true));
        assertFalse(WxEvents.leaveVisible(closing,user(2,11,"department_head"),"leave-5",true));
        assertFalse(WxEvents.leaveVisible(closing,user(4,10,"department_head"),"leave-5",true));
        assertFalse(WxEvents.leaveVisible(closing,teacher,"leave-5",true));
        var returned=leave("approved",6,true);
        assertTrue(WxEvents.leaveVisible(returned,teacher,"leave-6",true));
        assertFalse(WxEvents.leaveVisible(returned,teacher,"leave-6-flow-32",true));
        assertFalse(WxEvents.leaveVisible(returned,head,"leave-5",true));
        assertTrue(WxEvents.leaveVisible(leave("closed",8,false),teacher,"leave-8",false));
    }
}
