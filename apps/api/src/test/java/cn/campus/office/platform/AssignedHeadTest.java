package cn.campus.office.platform;

import java.time.*;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.RepairFlow.Role;

class AssignedHeadTest {
    private static Account head(long id,long unit) {
        return new Account(id,"u"+id,"负责人"+id,unit,"部门",List.of("teacher","department_head"),true);
    }
    private static final Account OWNER=head(1,10), FIRST=head(2,10), NEXT=head(3,10);
    private static final LocalDateTime START=LocalDateTime.of(2030,1,1,8,0);

    private static LeaveService.Request leave(Account reviewer,String state) {
        var period=new LeaveFlow.Interval(START,START.plusHours(8));
        var flow=new LeaveFlow(state,period,"closing".equals(state)?START.plusHours(4):null,false);
        return new LeaveService.Request(10,"QJ",4,1,OWNER.id(),10,reviewer.id(),"申请人","部门",
            reviewer.name(),"事假",flow,"","",0,1,null,0);
    }
    @Test void leaveAndClosingFollowTheEffectiveReviewerOnly() {
        for(String state:List.of("pending","closing")) {
            var before=leave(FIRST,state);
            var after=leave(NEXT,state);
            assertTrue(before.row(FIRST,START).todo());
            assertThrows(OfficeError.class,()->after.row(FIRST,START));
            assertThrows(OfficeError.class,()->after.row(head(NEXT.id(),11),START));
            assertTrue(after.row(NEXT,START).todo());
            assertTrue(after.row(NEXT,START).actions().contains(state.equals("pending")?"approve":"confirm"));
            assertEquals(NEXT.name(),after.row(OWNER,START).approver());
            assertFalse(leave(OWNER,state).row(OWNER,START).todo());
            assertFalse(WxEvents.leaveVisible(after,FIRST,"leave-4",true));
            assertTrue(WxEvents.leaveVisible(after,NEXT,"leave-4-flow-17",true));
            assertFalse(WxEvents.leaveVisible(before,NEXT,"leave-4-flow-17",true));
        }
    }

    private static RepairOrders.Job repair(long reviewer,String state) {
        return new RepairOrders.Job(42,"WX",7,OWNER.id(),10,"申请人","部门","标题","地点","说明",4L,1,5,
            "维修方",new RepairFlow(state,"",1,100,true),Instant.EPOCH,Instant.EPOCH,"",null,reviewer,"负责人"+reviewer,0);
    }
    @Test void namedQuotesDoNotGrantOtherUnitHeadsOrTheParticipantsApprovalRights() {
        var job=repair(NEXT.id(),"pricing");
        assertNull(job.role(FIRST));
        assertNull(job.role(head(NEXT.id(),11)));
        assertEquals(Role.HEAD,job.role(NEXT));
        assertTrue(job.row(job.role(NEXT),RepairFollowups.Status.empty()).todo());
        assertEquals(NEXT.name(),job.row(Role.OWNER,RepairFollowups.Status.empty()).approver());
        assertEquals("",job.row(Role.WORKER,RepairFollowups.Status.empty()).approver());
        assertEquals(Role.OWNER,repair(OWNER.id(),"pricing").role(OWNER));
        assertNull(repair(4,"pricing").role(head(4,10)));
        assertFalse(WxEvents.repairVisible(repair(FIRST.id(),"pricing"),NEXT,"HEAD-0-7-flow-17",true));
    }
    @Test void missingAssignmentAllowsHistoricalReadOnly() {
        assertNull(repair(0,"pricing").role(FIRST));
        var history=repair(0,"closed");
        assertEquals(Role.HEAD,history.role(FIRST));
        assertTrue(history.row(history.role(FIRST),RepairFollowups.Status.empty()).actions().isEmpty());
    }
}
