package cn.campus.office.platform;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.*;
import java.util.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

/** Keep simulation and signed plans in separate months. Billing gates only explicit paid services. */
@Service @Profile("local")
class SchoolPoints {
    private static final Logger LOG=LoggerFactory.getLogger(SchoolPoints.class);
    private final OfficeStore store;
    private final JdbcTemplate db;
    SchoolPoints(OfficeStore store) { this.store=store; db=store.db; }

    // Both admission paths already hold the school lock. Capture the immutable price and identity at
    // that instant, before a department change. With no plan this single indexed statement inserts zero.
    // Only invoke on original admissions, not on cache hits, retries, probes, tests or automatic OCR.
    static void record(JdbcTemplate db,String source,long id,LocalDate month,long actor,String service,String model,int fields) {
        boolean licensed=managed(db,month);
        try {
            int count=db.update("""
                INSERT INTO campus_point_event(school_id,source_type,source_id,month_start,version_no,
                    user_id,person,unit_id,unit_name,service_code,model_name,expected_fields)
                SELECT p.school_id,?,?,p.month_start,p.version_no,u.id,u.display_name,o.id,o.name,?,?,?
                FROM campus_point_plan p
                JOIN campus_user u ON u.school_id=p.school_id AND u.id=?
                JOIN campus_org_unit o ON o.school_id=u.school_id AND o.id=u.home_unit_id
                WHERE p.school_id=1 AND p.month_start=? AND NOT EXISTS(
                    SELECT 1 FROM campus_point_statement s WHERE s.school_id=p.school_id AND s.month_start=p.month_start)
                ORDER BY p.version_no DESC LIMIT 1
                """,source,id,service,model,fields,actor,month);
            if(licensed && count!=1)throw conflict("授权记录不完整，请核对学校积分池");
        } catch(RuntimeException unavailable) {
            if(licensed)throw unavailable;
            // No prompt, model response, account or SQL details in the log.
            LOG.warn("event=point_simulation_missed source={} id={} code={}",source,id,unavailable.getClass().getSimpleName());
        }
    }

    static boolean managed(JdbcTemplate db,LocalDate period){
        return Boolean.TRUE.equals(db.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM campus_license_grant WHERE school_id=1 AND kind='plan' AND month_start<=?)
            """,Boolean.class,period));
    }
    private static Revision licensedPlan(JdbcTemplate db,LocalDate period) {
        var plans=db.query("""
            SELECT p.version_no,p.base_points,p.extra_points,p.input_price,p.output_price,p.guide_price,
                   p.invoice_price,p.receipt_price,p.contract_price FROM campus_point_plan p
            JOIN campus_license_grant g USING(school_id,month_start,version_no)
            WHERE p.school_id=1 AND p.month_start=? ORDER BY p.version_no DESC LIMIT 1
            """,(r,n)->revision(r),period);
        return plans.isEmpty()?null:plans.getFirst();
    }

    // Only the current, signed plan and its aggregate. No administrator session or change history.
    record ServiceBalance(YearMonth month,long quota,String available) {}
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public ServiceBalance serviceBalance(){
        var month=YearMonth.from(AnnouncementRules.today());
        var period=month.atDay(1);
        var plan=licensedPlan(db,period);
        if(plan==null)return null;
        long quota=plan.base+plan.extra;
        return new ServiceBalance(month,quota,PointUsage.totals(db,period,quota).available());
    }

    // Caller holds the school's exclusive lock up to insertion. Every in-flight model reserves its
    // full permitted input and output. A retry stays on the original admission and month.
    static boolean allows(JdbcTemplate db,LocalDate period,String service,boolean model){
        if(!managed(db,period))return true;
        var plan=licensedPlan(db,period);
        if(plan==null)return false;
        var p=plan.prices;
        long units=model?16384*p.input+512*p.output:1000000L*switch(service){
            case "guide" -> p.guide;
            case "invoice" -> p.invoice;
            case "receipt" -> p.receipt;
            case "contract" -> p.contract;
            default -> throw invalid("不支持的计价服务");
        };
        if(units==0)return true;
        var usage=PointUsage.totals(db,period,plan.base+plan.extra);
        return new java.math.BigDecimal(usage.available()).movePointRight(6).longValueExact()>=units;
    }

    static YearMonth month(String text,YearMonth now) {
        if(text==null) return now;
        try {
            var value=YearMonth.parse(text);
            if(text.length()==7 && value.getYear()>=2020 && !value.isAfter(now)) return value;
        } catch(DateTimeException ignored) {}
        throw invalid("请选择 2020 年 1 月至本月的有效月份");
    }
    static void requireRoot(Account actor) {
        if(!actor.enabled() || !actor.roles().equals(List.of("super_admin"))) throw forbidden();
    }

    record Change(long version,String action,long amount,String reason,String actor,String createdAt,
                  long inputPrice,long outputPrice,long guide,long invoice,long receipt,long contract) {}
    record Board(String month,String currentMonth,boolean enabled,long version,long base,long extra,
                 long inputPrice,long outputPrice,long guide,long invoice,long receipt,long contract,
                 List<Change> history,PointUsage.Totals totals,boolean licensed,boolean managed) {}
    record Prices(long input,long output,long guide,long invoice,long receipt,long contract) {
        static final Prices ZERO=new Prices(0,0,0,0,0,0);
        private static long price(Fields f,String key) { return integer(f,key,1_000_000); }
        static Prices parse(Fields f) {
            return new Prices(price(f,"inputPrice"),price(f,"outputPrice"),price(f,"guide"),
                price(f,"invoice"),price(f,"receipt"),price(f,"contract"));
        }
    }
    private static long integer(Fields f,String key,long max) {
        Object value=f.data().get(key);
        if(value instanceof Integer || value instanceof Long) {
            long n=((Number)value).longValue();
            if(n>=0 && n<=max) return n;
        }
        throw invalid("请核对版本及试算单价，单价须为 0 至 1000000 的整数");
    }

    record Revision(long version,long base,long extra,Prices prices) {
        static final Revision EMPTY=new Revision(0,0,0,Prices.ZERO);
        Revision next(Command c) {
            if(version!=c.version) throw conflict("试算额度或价格已更新，请刷新后核对");
            if(c.action.equals("plan")) return new Revision(version+1,c.amount,extra,c.prices);
            if(version==0) throw conflict("请先设置本月试算套餐");
            if(extra+c.amount>1_000_000_000L) throw invalid("当月累计模拟追加不能超过 10 亿积分");
            return new Revision(version+1,base,extra+c.amount,prices);
        }
    }
    record Command(String request,String action,LocalDate period,long version,long amount,String reason,Prices prices) {
        static Command parse(Map<String,Object> body,YearMonth now) {
            var f=new Fields(body);
            String action=f.text("action",8);
            var prices=switch(action) {
                case "plan" -> Prices.parse(f.only("requestId","action","version","month","amount","reason",
                    "inputPrice","outputPrice","guide","invoice","receipt","contract"));
                case "add" -> {
                    f.only("requestId","action","version","month","amount","reason");
                    yield null;
                }
                default -> throw invalid("请选择试算套餐或模拟追加");
            };
            var value=month(f.text("month",7),now);
            if(!now.equals(value)) throw conflict("仅可修改本月试算，请刷新后核对");
            long amount=f.id("amount");
            if(amount>100_000_000L) throw invalid("模拟额度应为 1 至 1 亿的整数");
            return new Command(AnnouncementRules.requestId(f),action,value.atDay(1),integer(f,"version",Integer.MAX_VALUE),
                amount,f.text("reason",200),prices);
        }
    }

    private static Revision revision(ResultSet r) throws SQLException {
        return new Revision(r.getLong("version_no"),r.getLong("base_points"),r.getLong("extra_points"),
            new Prices(r.getLong("input_price"),r.getLong("output_price"),r.getLong("guide_price"),
                r.getLong("invoice_price"),r.getLong("receipt_price"),r.getLong("contract_price")));
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Board board(Account actor,String text) {
        requireRoot(actor);
        var now=YearMonth.from(AnnouncementRules.today());
        var period=month(text,now).atDay(1);
        var changes=new ArrayList<Change>();
        var plans=db.query("""
            SELECT * FROM campus_point_plan WHERE school_id=1 AND month_start=? ORDER BY version_no DESC LIMIT 50
            """,(r,n)->{
                var row=revision(r);
                var p=row.prices;
                changes.add(new Change(row.version,r.getString("action_code"),r.getLong("amount"),r.getString("reason"),
                    r.getString("actor_name"),r.getTimestamp("created_at").toInstant().toString(),
                    p.input,p.output,p.guide,p.invoice,p.receipt,p.contract));
                return row;
            },period);
        var row=plans.isEmpty()?Revision.EMPTY:plans.getFirst();
        var p=row.prices;
        var totals=PointUsage.totals(db,period,row.base+row.extra);
        return new Board(YearMonth.from(period).toString(),now.toString(),row.version>0,row.version,row.base,row.extra,
            p.input,p.output,p.guide,p.invoice,p.receipt,p.contract,changes,totals,
            store.count("SELECT COUNT(*) FROM campus_license_grant WHERE school_id=1 AND month_start=?",period)>0,
            store.count("SELECT COUNT(*) FROM campus_license_grant WHERE school_id=1")>0);
    }

    // Serialize policy revisions with admissions. Verify a replay against the original submitted values
    // before checking freshness, so a lost successful response does not grant the increment twice.
    @Transactional(isolation=Isolation.READ_COMMITTED)
    public void configure(String token,Map<String,Object> body) {
        var actor=store.writing(token,true);
        requireRoot(actor);
        var c=Command.parse(body,YearMonth.from(AnnouncementRules.today()));
        if(store.count("SELECT COUNT(*) FROM campus_license_grant WHERE school_id=1")>0)
            throw conflict("本校已启用签名授权，请导入签发文件");
        var existing=db.query("""
            SELECT * FROM campus_point_plan WHERE school_id=1 AND request_id=?
            """,(r,n)->{
                var old=revision(r);
                String action=r.getString("action_code");
                return actor.id()==r.getLong("actor_id") && c.equals(new Command(c.request,action,
                    r.getObject("month_start",LocalDate.class),old.version-1,r.getLong("amount"),
                    r.getString("reason"),action.equals("plan")?old.prices:null));
            },c.request);
        if(!existing.isEmpty()) {
            if(!existing.getFirst()) throw conflict("请求号已使用，请勿更换试算内容");
            return;
        }
        append(actor,c,false);
    }

    long append(Account actor,Command c,boolean authorized) {
        if(store.count("SELECT COUNT(*) FROM campus_point_statement WHERE school_id=1 AND month_start=?",c.period)>0)
            throw conflict("该月已冻结");
        var previous=db.query("""
            SELECT * FROM campus_point_plan WHERE school_id=1 AND month_start=? ORDER BY version_no DESC LIMIT 1
            """,(r,n)->revision(r),c.period).stream().findFirst().orElse(Revision.EMPTY);
        var row=previous.next(c);
        var p=row.prices;
        db.update("""
            INSERT INTO campus_point_plan(school_id,month_start,version_no,actor_id,actor_name,request_id,action_code,
                amount,base_points,extra_points,input_price,output_price,guide_price,invoice_price,receipt_price,contract_price,reason)
            VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,c.period,row.version,actor.id(),actor.name(),c.request,c.action,c.amount,row.base,row.extra,p.input,p.output,
                p.guide,p.invoice,p.receipt,p.contract,c.reason);
        store.audit(actor.id(),(authorized?"license_":"sim_point_")+c.action,row.version);
        return row.version;
    }
}
