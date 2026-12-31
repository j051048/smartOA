package cn.campus.office.platform;

import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.PaymentBook.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import static org.junit.jupiter.api.Assertions.*;

class WxPaymentMessagesTest {
    private static Account account(long id,String role) {
        return new Account(id,"u"+id,"个人姓名",1,"部门",List.of(role),true);
    }
    private final Account applicant=account(1,"teacher"),cashier=account(2,"finance"),
        maker=account(3,"finance"),reviewer=account(4,"school_leader");
    private String stage="ready";
    private int version=1;
    private boolean budget=true;
    private final List<String> sent=new ArrayList<>();
    private final OfficeStore store=new OfficeStore(new JdbcTemplate(){
        @Override public <T> T queryForObject(String sql,Class<T> type,Object... args) {
            assertTrue(sql.contains("cashier_id"));
            return type.cast(cashier.id());
        }
        @Override @SuppressWarnings("unchecked") public <T> T queryForObject(String sql,RowMapper<T> mapper) {
            assertTrue(sql.contains("campus_school_modules"));
            return (T)new SchoolModules.Settings(1,true,true,true,budget);
        }
    }) {
        @Override List<Account> accounts(Long id) {
            return List.of(applicant,cashier,maker,reviewer).stream().filter(a->a.id()==id).toList();
        }
    };
    private final WxInbox inbox=new WxInbox(store,null) {
        @Override void add(long recipient,String module,long id,String key,String kind,String title,String summary) {
            assertEquals("claim",module);
            assertEquals(99,id);
            assertTrue(key.matches("[a-z0-9-]{1,80}"));
            assertTrue(title.length()<=20 && summary.length()<=20);
            assertFalse((title+summary).matches(".*(个人姓名|银行流水|原始票据|冲正原因).*"));
            sent.add(recipient+" "+kind+" "+title+" "+key);
        }
    };
    private static Item item(long itemId,long revision,String stage,int version,Account who) {
        return new Item(itemId,revision,"报账单","归档号","原始票据","个人姓名",1234,
            stage.equals("receipt")?"paid":stage,version,"银行流水","","","冲正原因","","",
            who.id()==2 && stage.equals("ready"),who.id()==2 && stage.equals("paid"),
            who.id()==3 && stage.equals("receipt"),false,who.id()==4 && stage.equals("reversing"),false);
    }
    private static Group batch(Account actor,String state,Item... items) {
        var b=new Batch(12,"付款批次",1,"部门","制单",2,"出纳","审批人","",1234,
            state,1,"","","",state.equals("pending") && actor.id()==4,List.of(items),"strict",false);
        return new Group(b,3,4,4,4,Arrays.stream(items).map(i->new Line(i,1,0,"",0)).toList());
    }
    private final PaymentBook book=new PaymentBook(store) {
        @Override Group group(Account actor,long id) {
            if(id!=12) throw OfficeError.missing();
            var state=switch(stage) { case "pending","rejected" -> stage; default -> "approved"; };
            return batch(actor,state,item(32,99,stage,version,actor));
        }
    };
    private final WxEvents events=new WxEvents(store,inbox,null,null,new WxPaymentMessages(store,inbox,book));

    @Test void onlyAssignedOperatorsSeeCurrentWorkAndTeacherGetsSafeResults() {
        events.payment(12,null,"ready");
        String ready="pay-work-12-0-1";
        assertEquals(List.of("2 todo 报账待付款 "+ready),sent);
        assertTrue(events.visible(cashier,"claim",99,ready,"todo"));
        for(var actor:List.of(applicant,reviewer,maker,account(2,"teacher")))
            assertFalse(events.visible(actor,"claim",99,ready,"todo"));
        assertFalse(events.visible(cashier,"claim",98,ready,"todo"));
        assertFalse(events.visible(cashier,"claim",99,ready,"progress"));
        assertFalse(events.visible(cashier,"claim",99,"pay-work-13-0-1","todo"));
        budget=false;
        assertFalse(events.visible(cashier,"claim",99,ready,"todo"));
        budget=true;
        stage="paid"; version++;
        events.payment(12,32L,"register");
        assertFalse(events.visible(cashier,"claim",99,ready,"todo"));
        var upload="pay-work-12-32-2";
        assertTrue(events.visible(cashier,"claim",99,upload,"todo"));
        stage="receipt"; version++;
        events.payment(12,32L,"receipt");
        assertFalse(events.visible(cashier,"claim",99,upload,"todo"));
        assertTrue(events.visible(maker,"claim",99,"pay-work-12-32-3","todo"));
        stage="posted"; version++;
        events.payment(12,32L,"post");
        assertFalse(events.visible(maker,"claim",99,"pay-work-12-32-3","todo"));
        assertEquals(List.of("2 todo 报账待付款 "+ready,"1 progress 报账已付款 pay-result-32-2",
            "2 todo 付款待补回单 "+upload,"3 todo 报账待入账 pay-work-12-32-3",
            "1 progress 报账已入账 pay-result-32-4"),sent);
        assertNull(WxPaymentMessages.batchId("pay-result-32-2"));
        assertEquals(12L,WxPaymentMessages.batchId(upload));
    }

    @Test void approvalReversalAndFailureRouteToSeparatePeople() {
        stage="pending";
        events.payment(12,null,"batch");
        stage="rejected";
        events.payment(12,null,"reject");
        stage="ready";
        events.payment(12,null,"approve");
        stage="failed"; version++;
        events.payment(12,32L,"fail");
        stage="reversing"; version++;
        events.payment(12,32L,"reverse");
        stage="paid"; version++;
        events.payment(12,32L,"deny_reverse");
        assertFalse(events.visible(reviewer,"claim",99,"pay-work-12-32-3","todo"));
        stage="reversed"; version++;
        events.payment(12,32L,"reversed");
        assertEquals(List.of("4 todo 付款批次待审批 pay-work-12-0-1","3 progress 付款批次已退回 pay-work-12-0-1",
            "2 todo 报账待付款 pay-work-12-0-1","1 progress 报账付款未成功 pay-result-32-2",
            "4 todo 付款冲正待审批 pay-work-12-32-3","2 todo 付款待补回单 pay-work-12-32-4",
            "1 progress 报账付款已冲正 pay-result-32-5"),sent);
    }

    @Test void mixedBatchRetainsOneCashierReminderUntilTheLastReadyItem() {
        var first=item(32,99,"paid",2,cashier);
        var some=batch(cashier,"approved",first,item(33,100,"ready",1,cashier));
        var notice=WxPaymentMessages.work(cashier,some,null);
        assertEquals(99,notice.revision());
        assertEquals("pay-work-12-0-1",notice.key());
        assertNull(WxPaymentMessages.work(cashier,batch(cashier,"approved",first,item(33,100,"failed",2,cashier)),null));
    }
}
