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
import cn.campus.office.platform.LicenseSeal.Payload;
import static cn.campus.office.platform.OfficeError.*;

@RestController @Profile("local")
@RequestMapping("/api/v1/admin/commercial/license")
class SchoolLicense {
    private final OfficeStore store;
    private final SchoolPoints points;
    private final CreditOrders orders;
    private final LicenseSeal seal;
    SchoolLicense(OfficeStore store,SchoolPoints points,CreditOrders orders,LicenseSeal seal){
        this.store=store;this.points=points;this.orders=orders;this.seal=seal;
    }
    record Grant(String kind,String serial,String schoolCode,String contract,String plan,String month,long amount,
                 String priceVersion,String orderNo,String paymentRef,long amountCents,long inputPrice,long outputPrice,
                 long guide,long invoice,long receipt,long contractPrice,long version,String importedAt){}
    record View(String schoolCode,String schoolName,boolean configured,boolean managed,String month,String currentMonth,
                boolean active,List<Grant> plans,List<Grant> grants,List<CreditOrders.Order> orders,String nextMonth){}
    private static final String GRANTS="""
        SELECT g.*,s.code,p.input_price,p.output_price,p.guide_price,p.invoice_price,p.receipt_price,p.contract_price
        FROM campus_license_grant g JOIN campus_point_plan p USING(school_id,month_start,version_no)
        JOIN campus_school s ON s.id=g.school_id WHERE g.school_id=1
        """;
    static Grant row(ResultSet r,int n)throws SQLException {
        return new Grant(r.getString("kind"),r.getString("serial"),r.getString("code"),r.getString("contract_code"),
            r.getString("plan_name"),YearMonth.from(r.getObject("month_start",LocalDate.class)).toString(),r.getLong("amount"),
            r.getString("price_version"),Objects.toString(r.getString("order_no"),""),Objects.toString(r.getString("payment_ref"),""),
            r.getLong("amount_cents"),r.getLong("input_price"),r.getLong("output_price"),r.getLong("guide_price"),
            r.getLong("invoice_price"),r.getLong("receipt_price"),r.getLong("contract_price"),r.getLong("version_no"),
            r.getTimestamp("created_at").toInstant().toString());
    }
    private static YearMonth now(){return YearMonth.from(AnnouncementRules.today());}
    private static YearMonth period(String text){
        return SchoolPoints.month(text,now().plusMonths(12));
    }
    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public View view(@AuthenticationPrincipal Ticket t,@RequestParam(required=false) String month){
        SchoolPoints.requireRoot(t.user());
        var m=month==null?now():period(month);
        var school=store.db.queryForMap("SELECT code,name FROM campus_school WHERE id=1");
        var list=store.db.query(GRANTS+" AND g.month_start=? ORDER BY g.version_no DESC",SchoolLicense::row,m.atDay(1));
        var plans=store.db.query(GRANTS+" AND g.kind='plan' ORDER BY g.month_start DESC LIMIT 24",SchoolLicense::row);
        return new View((String)school.get("code"),(String)school.get("name"),seal.configured(),!plans.isEmpty(),
            m.toString(),now().toString(),m.equals(now())&&!list.isEmpty(),plans,list,orders.forMonth(m.atDay(1)),now().plusMonths(1).toString());
    }
    @PostMapping("/preview") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Grant preview(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body){
        return handle(t.user(),body,false);
    }
    @PostMapping("/import") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Grant apply(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body){
        return handle(store.writing(t.token(),true),body,true);
    }
    private Grant handle(Account actor,Map<String,Object> body,boolean commit){
        SchoolPoints.requireRoot(actor);
        var file=new Fields(body).only("file").text("file",16384);
        Payload g=seal.verify(file);
        if(!g.schoolCode().equals(store.db.queryForObject("SELECT code FROM campus_school WHERE id=1",String.class)))
            throw invalid("校码不匹配，不能跨校使用授权");
        var duplicate=store.db.query(GRANTS+" AND g.serial=?",(r,n)->{
            if(!g.equals(seal.verify(r.getString("signed_file"))))throw conflict("此授权码已用于其他内容");
            return row(r,n);
        },g.serial());
        if(!duplicate.isEmpty())return duplicate.getFirst();
        var m=period(g.month());
        if(m.isBefore(now()))throw conflict("授权已过期");
        var date=m.atDay(1);
        boolean plan=g.kind().equals("plan");
        var p=g.rates();
        long latest=store.count("SELECT COUNT(*) FROM campus_point_plan WHERE school_id=1 AND month_start=?",date);
        if(plan){
            if(latest!=0)throw conflict("该月已设套餐或已开始试算，请选择未配置的月份");
        }else{
            if(!m.equals(now()))throw conflict("充值仅限当月已启用的套餐");
            var base=store.db.query(GRANTS+" AND g.month_start=? AND g.kind='plan'",SchoolLicense::row,date)
                .stream().findFirst().orElseThrow(()->conflict("请先导入当月套餐"));
            if(!g.baseSerial().equals(base.serial) || !g.contract().equals(base.contract) || !g.plan().equals(base.plan)
                || !g.priceVersion().equals(base.priceVersion) || !p.equals(new SchoolPoints.Prices(base.inputPrice,
                base.outputPrice,base.guide,base.invoice,base.receipt,base.contractPrice)))throw conflict("充值授权与套餐或计价版本不匹配");
            var order=orders.find(g.orderNo());
            if(!order.state().equals("approved") || !order.serial().equals(base.serial) || !order.month().equals(g.month())
                || order.amount()!=g.amount() || order.amountCents()!=g.amountCents())throw conflict("订单未通过、已经发放或金额不符");
            if(store.count("SELECT COUNT(*) FROM campus_license_grant WHERE school_id=1 AND payment_ref=?",g.paymentRef())!=0)
                throw conflict("该收款流水已经发放积分");
            var extra=store.db.queryForObject("SELECT MAX(extra_points) FROM campus_point_plan WHERE school_id=1 AND month_start=?",Long.class,date);
            if(extra==null || extra+g.amount()>1000000000L)throw conflict("超出当月追加上限");
        }
        if(!commit)return new Grant(g.kind(),g.serial(),g.schoolCode(),g.contract(),g.plan(),g.month(),g.amount(),
            g.priceVersion(),g.orderNo(),g.paymentRef(),g.amountCents(),p.input(),p.output(),p.guide(),p.invoice(),p.receipt(),
            p.contract(),latest+1,"");
        long version=points.append(actor,new SchoolPoints.Command(UUID.randomUUID().toString(),plan?"plan":"add",date,latest,
            g.amount(),"授权 "+g.serial(),plan?p:null),true);
        store.db.update("""
            INSERT INTO campus_license_grant(school_id,serial,month_start,version_no,kind,contract_code,plan_name,
              price_version,order_no,payment_ref,amount,amount_cents,signed_file,actor_id)
            VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,g.serial(),date,version,g.kind(),g.contract(),g.plan(),g.priceVersion(),plan?null:g.orderNo(),
            plan?null:g.paymentRef(),g.amount(),g.amountCents(),file,actor.id());
        return store.db.query(GRANTS+" AND g.serial=?",SchoolLicense::row,g.serial()).getFirst();
    }
}
