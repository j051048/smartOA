package cn.campus.office.platform;

import java.sql.*;
import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@RestController @Profile("local")
class CreditOrders {
    private final OfficeStore store;
    CreditOrders(OfficeStore store){this.store=store;}

    record Order(String orderNo,String month,String serial,long amount,long amountCents,String reason,
                 String creator,String createdAt,String state,String reviewer,String note,String reviewedAt,String paymentRef) {}
    private static final String SELECT="""
        SELECT o.*,r.actor_name AS reviewer,r.decision,r.note,r.created_at AS reviewed_at,g.payment_ref
        FROM campus_credit_order o
        LEFT JOIN campus_credit_review r USING(school_id,order_no)
        LEFT JOIN campus_license_grant g ON g.school_id=o.school_id AND g.order_no=o.order_no
        WHERE o.school_id=1
        """;
    private static Order row(ResultSet r,int n)throws SQLException {
        var reviewed=r.getTimestamp("reviewed_at");
        String state=r.getString("payment_ref")!=null?"granted":reviewed==null?"pending":
            "approve".equals(r.getString("decision"))?"approved":"rejected";
        return new Order(r.getString("order_no"),YearMonth.from(r.getObject("month_start",LocalDate.class)).toString(),
            r.getString("base_serial"),r.getLong("amount"),r.getLong("amount_cents"),r.getString("reason"),
            r.getString("actor_name"),r.getTimestamp("created_at").toInstant().toString(),state,
            Objects.toString(r.getString("reviewer"),""),Objects.toString(r.getString("note"),""),
            reviewed==null?"":reviewed.toInstant().toString(),Objects.toString(r.getString("payment_ref"),""));
    }
    List<Order> forMonth(LocalDate date){
        return store.db.query(SELECT+" AND o.month_start=? ORDER BY o.created_at DESC,o.order_no",CreditOrders::row,date);
    }
    Order find(String no){
        return store.db.query(SELECT+" AND o.order_no=?",CreditOrders::row,no).stream().findFirst()
            .orElseThrow(()->invalid("未找到对应的充值订单"));
    }

    @PostMapping("/api/v1/admin/commercial/orders")
    @Transactional(isolation=Isolation.READ_COMMITTED)
    public Order create(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body){
        var actor=store.writing(t.token(),true);
        SchoolPoints.requireRoot(actor);
        var f=new Fields(body).only("month","amount","amountCents","reason","requestId");
        var id=AnnouncementRules.requestId(f);
        var month=f.text("month",7);
        long amount=f.id("amount"),cents=f.id("amountCents");
        String reason=f.text("reason",200);
        if(amount>100_000_000 || cents>100_000_000)throw invalid("积分和订单金额（分）均不得超过一亿");
        var previous=store.db.query(SELECT+" AND o.request_id=?",(r,n)->{
            var order=row(r,n);
            if(actor.id()!=r.getLong("actor_id") || amount!=order.amount || cents!=order.amountCents ||
                !reason.equals(order.reason) || !month.equals(order.month))throw conflict("请求号已用于其他订单");
            return order;
        },id);
        if(!previous.isEmpty())return previous.getFirst();
        var period=AnnouncementRules.today().withDayOfMonth(1);
        if(!YearMonth.from(period).toString().equals(month))throw conflict("只能申请当月充值");
        var serial=store.db.queryForList("""
            SELECT serial FROM campus_license_grant WHERE school_id=1 AND month_start=? AND kind='plan'
            """,String.class,period).stream().findFirst().orElseThrow(()->conflict("请先导入本月套餐授权"));
        var no="CZ-"+UUID.randomUUID();
        store.db.update("""
            INSERT INTO campus_credit_order(school_id,order_no,request_id,month_start,base_serial,
              amount,amount_cents,reason,actor_id,actor_name) VALUES(1,?,?,?,?,?,?,?,?,?)
            """,no,id,period,serial,amount,cents,reason,actor.id(),actor.name());
        store.audit(actor.id(),"credit_requested",actor.id());
        return find(no);
    }
    private static void reviewer(Account actor){
        if(!actor.enabled() || !actor.has("school_leader") || actor.has("super_admin") || actor.repairWorker())throw forbidden();
    }
    @GetMapping("/api/v1/commercial/approvals")
    public List<Order> list(@AuthenticationPrincipal Ticket t){
        reviewer(t.user());
        return store.db.query(SELECT+"""
             ORDER BY (r.order_no IS NULL AND o.month_start=?) DESC,o.created_at DESC,o.order_no LIMIT 100
            """,CreditOrders::row,AnnouncementRules.today().withDayOfMonth(1));
    }

    @PostMapping("/api/v1/commercial/approvals")
    @Transactional(isolation=Isolation.READ_COMMITTED)
    public Order review(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body){
        var actor=store.writing(t.token(),true);
        reviewer(actor);
        var f=new Fields(body).only("orderNo","action","note");
        String no=f.text("orderNo",64),decision=f.text("action",7),note=f.text("note",200);
        if(!Set.of("approve","reject").contains(decision))throw invalid("请选择通过或驳回");
        var order=find(no);
        if(store.count("SELECT COUNT(*) FROM campus_credit_order WHERE school_id=1 AND order_no=? AND actor_id=?",no,actor.id())>0)
            throw forbidden();
        if(!order.state.equals("pending")){
            if(store.count("""
                SELECT COUNT(*) FROM campus_credit_review WHERE school_id=1 AND order_no=? AND actor_id=?
                AND decision=? AND BINARY note=BINARY ?
                """,no,actor.id(),decision,note)>0)return order;
            throw conflict("此单已经审批，请刷新");
        }
        if(!YearMonth.from(AnnouncementRules.today()).toString().equals(order.month))throw conflict("该订单不在当月有效期内");
        store.db.update("""
            INSERT INTO campus_credit_review(school_id,order_no,actor_id,actor_name,decision,note) VALUES(1,?,?,?,?,?)
            """,no,actor.id(),actor.name(),decision,note);
        store.audit(actor.id(),"credit_"+decision,actor.id());
        return find(no);
    }
}
