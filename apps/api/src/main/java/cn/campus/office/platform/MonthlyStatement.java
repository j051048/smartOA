package cn.campus.office.platform;

import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

/** A frozen month is compared to the same business outcomes used by the live points board.
 * Downloads return the exact saved bytes. No names, prompts, attachments or operator notes. */
@RestController @Profile("local")
@RequestMapping("/api/v1/admin/commercial/statement")
class MonthlyStatement {
    private static final int LIMIT=32*1024*1024;
    private final OfficeStore store;
    private final ObjectMapper mapper;
    private final LicenseSeal license;

    MonthlyStatement(OfficeStore store,ObjectMapper mapper,LicenseSeal license) {
        this.store=store; this.mapper=mapper; this.license=license;
    }

    record View(String month,long version,boolean licensed,boolean frozen,boolean canFreeze,String reason,
                String sha256,String frozenAt,long calls,String settled,String available,String overage,boolean matches) {}
    record Plan(long version,String action,long amount,long base,long extra,long inputPrice,long outputPrice,
                long guide,long invoice,long receipt,long contract,String serial,String signedFile) {}
    record Line(String source,String id,String service,long version,String state,long inputTokens,long outputTokens,String settled) {}
    record Snapshot(int format,String schoolCode,String month,long version,boolean licensed,String frozenAt,
                    List<Plan> plans,List<Line> events,PointUsage.Totals totals) {}
    private record Seal(byte[] bytes,String sha256,Snapshot data) {}
    private record Month(long version,boolean licensed,PointUsage.Totals totals,String issue) {}

    private static LocalDate month(Map<String,String> args){
        if(!args.keySet().equals(Set.of("month")))throw invalid("请指定结算月份");
        return SchoolPoints.month(args.get("month"),YearMonth.from(AnnouncementRules.today())).atDay(1);
    }

    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public View read(@AuthenticationPrincipal Ticket ticket,@RequestParam Map<String,String> args) {
        SchoolPoints.requireRoot(ticket.user());
        var period=month(args);
        var code=schoolCode();
        var frozen=stored(period,code);
        var current=measure(period);
        if(frozen!=null)return compare(period,code,frozen,current);
        return view(YearMonth.from(period).toString(),current.version,current.licensed,current.totals,null,current.issue,false);
    }

    @PostMapping @Transactional(isolation=Isolation.REPEATABLE_READ)
    public View freeze(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        // Acquire the same admission lock as the agent/model and authorization flows before the first consistent read.
        var actor=store.writing(ticket.token(),true);
        SchoolPoints.requireRoot(actor);
        var fields=new Fields(body).only("month","version");
        var period=month(Map.of("month",fields.text("month",7)));
        long expected=fields.id("version");
        var code=schoolCode();
        var prior=stored(period,code);
        if(prior!=null) {
            if(expected!=prior.data.version)throw conflict("该月已冻结，请刷新账单版本");
            return compare(period,code,prior,measure(period));
        }
        var current=measure(period);
        if(!current.issue.isEmpty())throw conflict(current.issue);
        if(expected!=current.version)throw conflict("计价版本已变更，请刷新核对");
        var now=Instant.now().truncatedTo(ChronoUnit.MILLIS);
        var data=capture(period,code,current,now.toString());
        byte[] bytes=mapper.writeValueAsBytes(data);
        if(bytes.length>LIMIT)throw conflict("本月明细超过 32 MiB，未生成不完整账单");
        var hash=ArchiveEvidence.hash(bytes);
        store.db.update("""
            INSERT INTO campus_point_statement(school_id,month_start,version_no,actor_id,frozen_at,snapshot,sha256)
            VALUES(1,?,?,?,?,?,?)
            """,period,expected,actor.id(),LocalDateTime.ofInstant(now,ZoneOffset.UTC),bytes,hash);
        store.audit(actor.id(),"point_statement_freeze",key(period));
        return view(data.month,data.version,data.licensed,data.totals,new Seal(bytes,hash,data),"",true);
    }

    @GetMapping("/export") @Transactional
    public ResponseEntity<byte[]> export(@AuthenticationPrincipal Ticket ticket,@RequestParam Map<String,String> args) {
        var actor=store.writing(ticket.token(),false);
        SchoolPoints.requireRoot(actor);
        var period=month(args);
        var frozen=stored(period,schoolCode());
        if(frozen==null)throw conflict("请先完成月结冻结");
        store.audit(actor.id(),"point_statement_export",key(period));
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).contentType(MediaType.APPLICATION_JSON)
            .header(HttpHeaders.CONTENT_DISPOSITION,"attachment; filename=statement-"+YearMonth.from(period)+".json")
            .header("X-Statement-SHA256",frozen.sha256).body(frozen.bytes);
    }

    private String schoolCode() {
        return store.db.queryForObject("SELECT code FROM campus_school WHERE id=1",String.class);
    }
    private static int key(LocalDate period) { return period.getYear()*100+period.getMonthValue(); }

    private Seal stored(LocalDate period,String code) {
        var items=store.db.query("""
            SELECT snapshot,sha256,version_no,frozen_at FROM campus_point_statement WHERE school_id=1 AND month_start=?
            """,(r,n)->{
                var bytes=r.getBytes(1);
                var hash=r.getString(2);
                var version=r.getLong(3);
                var frozen=r.getObject(4,LocalDateTime.class).toInstant(ZoneOffset.UTC).toString();
                try {
                    if(bytes.length<=LIMIT && ArchiveEvidence.hash(bytes).equals(hash)){
                        var snap=mapper.readValue(bytes,Snapshot.class);
                        if(snap.format==1 && snap.version==version && code.equals(snap.schoolCode) &&
                            frozen.equals(snap.frozenAt) && YearMonth.from(period).toString().equals(snap.month))
                            return new Seal(bytes,hash,snap);
                    }
                } catch(RuntimeException malformed) { /* Reject inconsistent evidence without echoing the file. */ }
                throw conflict("冻结文件校验异常，请与独立留存的原件核对");
            },period);
        return items.isEmpty()?null:items.getFirst();
    }

    static String blocker(YearMonth month,YearMonth now,long version,long grants,long calls,long running) {
        if(!month.isBefore(now))return "当月尚未结束，次月可冻结";
        if(version==0)return "该月未设置积分套餐";
        if(grants!=0 && grants!=version)return "授权凭据不完整，请先核对";
        if(running!=0)return "仍有 "+running+" 笔调用在处理，请待结算或释放后再冻结";
        if(version>5000 || calls>120000)return "月度明细超过单份文件上限，未冻结";
        return "";
    }
    private Month measure(LocalDate period){
        var latest=store.db.query("""
            SELECT version_no,base_points+extra_points FROM campus_point_plan
            WHERE school_id=1 AND month_start=? ORDER BY version_no DESC LIMIT 1
            """,(r,n)->new long[]{r.getLong(1),r.getLong(2)},period);
        var price=latest.isEmpty()?new long[]{0,0}:latest.getFirst();
        long grants=store.count("SELECT COUNT(*) FROM campus_license_grant WHERE school_id=1 AND month_start=?",period);
        var t=PointUsage.totals(store.db,period,price[1]);
        var issue=blocker(YearMonth.from(period),YearMonth.from(AnnouncementRules.today()),price[0],grants,t.calls(),t.running());
        return new Month(price[0],grants>0,t,issue);
    }

    private Snapshot capture(LocalDate period,String code,Month current,String at) {
        // Price history is not limited to the UI's most recent 50 entries.
        var plans=store.db.query("""
            SELECT p.*,g.serial,g.signed_file,g.kind,g.amount grant_amount,g.amount_cents,g.contract_code,g.plan_name,
                g.price_version,COALESCE(g.payment_ref,'') payment_ref,COALESCE(g.order_no,'') order_no,
                COALESCE(o.base_serial,'') base_serial,o.month_start ordered_month,o.amount ordered_points,
                o.amount_cents ordered_cents,r.decision,r.actor_id<>o.actor_id independent_review
            FROM campus_point_plan p
            LEFT JOIN campus_license_grant g ON g.school_id=p.school_id AND g.month_start=p.month_start AND g.version_no=p.version_no
            LEFT JOIN campus_credit_order o ON o.school_id=g.school_id AND o.order_no=g.order_no
            LEFT JOIN campus_credit_review r ON r.school_id=o.school_id AND r.order_no=o.order_no
            WHERE p.school_id=1 AND p.month_start=? ORDER BY p.version_no
            """,(r,n)->{
                var serial=r.getString("serial");
                var file=r.getString("signed_file");
                var action=r.getString("action_code");
                var amount=r.getLong("amount");
                if(n+1!=r.getLong("version_no") || current.licensed && (serial==null || file==null || file.isBlank() ||
                    r.getLong("grant_amount")!=amount || !(action.equals("plan")?"plan":"credit").equals(r.getString("kind"))))
                    throw conflict("套餐价格与授权版本不一致，未冻结");
                var plan=new Plan(n+1,action,amount,r.getLong("base_points"),r.getLong("extra_points"),r.getLong("input_price"),
                    r.getLong("output_price"),r.getLong("guide_price"),r.getLong("invoice_price"),
                    r.getLong("receipt_price"),r.getLong("contract_price"),serial==null?"":serial,file==null?"":file);
                if(current.licensed){
                    long cents=r.getLong("amount_cents");
                    var expected=new LicenseSeal.Payload(r.getString("kind"),serial,code,r.getString("contract_code"),
                        r.getString("plan_name"),r.getString("price_version"),YearMonth.from(period).toString(),
                        r.getString("base_serial"),r.getString("order_no"),r.getString("payment_ref"),amount,cents,
                        new SchoolPoints.Prices(plan.inputPrice,plan.outputPrice,plan.guide,plan.invoice,plan.receipt,plan.contract));
                    if(!license.verify(file).equals(expected))throw conflict("签名授权与计价版本不一致");
                    if(n>0 && (!"approve".equals(r.getString("decision")) || !r.getBoolean("independent_review") ||
                        !period.equals(r.getObject("ordered_month",LocalDate.class)) || r.getLong("ordered_points")!=amount ||
                        r.getLong("ordered_cents")!=cents))throw conflict("追加订单与授权或审批不一致");
                }
                return plan;
            },period);
        if(plans.size()!=current.version)throw conflict("套餐版本数量异常");
        long base=0,extra=0;
        Plan prior=null;
        for(var p:plans){
            if(p.action.equals("plan"))base=p.amount;
            else{
                if(prior==null || p.guide!=prior.guide || p.invoice!=prior.invoice || p.receipt!=prior.receipt ||
                    p.contract!=prior.contract || p.inputPrice!=prior.inputPrice || p.outputPrice!=prior.outputPrice)
                    throw conflict("追加记录单价与原套餐不一致");
                extra+=p.amount;
            }
            if(p.base!=base || p.extra!=extra)throw conflict("累计额度与变更记录不一致");
            prior=p;
        }
        if(!sourcesPresent(period))throw conflict("调用凭证与计费来源不一致，请先核对");
        var lines=store.db.query(PointUsage.EVENTS+PointUsage.VALUED+"""
            SELECT source_type,source_id,service_code,version_no,outcome,inputs,outputs,settled
            FROM valued ORDER BY source_type,source_id
            """,(r,n)->new Line(r.getString(1),r.getString(2),r.getString(3),r.getLong(4),r.getString(5),
                r.getLong(6),r.getLong(7),PointUsage.points(r.getBigDecimal(8))),period);
        if(lines.size()!=current.totals.calls())throw conflict("调用行数异常，请重新核对");
        return new Snapshot(1,code,YearMonth.from(period).toString(),current.version,current.licensed,at,plans,lines,current.totals);
    }

    // The live report uses LEFT JOIN to include releases. A missing source must not become a zero-price release at close.
    private boolean sourcesPresent(LocalDate period) {
        return store.count("""
            SELECT COUNT(*) FROM campus_point_event e
            LEFT JOIN campus_agent_run r ON e.source_type='agent' AND r.school_id=e.school_id AND r.id=e.source_id
            LEFT JOIN campus_ai_advice a ON e.source_type='model' AND a.school_id=e.school_id AND a.id=e.source_id
            LEFT JOIN campus_model_call m ON m.school_id=a.school_id AND m.advice_id=a.id AND m.attempt=1
            WHERE e.school_id=1 AND e.month_start=? AND
                ((e.source_type='agent' AND (r.id IS NULL OR r.user_id<>e.user_id OR r.unit_id<>e.unit_id
                    OR r.agent_code<>e.service_code OR r.month_start<>e.month_start))
                OR (e.source_type='model' AND (a.id IS NULL OR m.id IS NULL OR m.status_code IN ('BUDGET','RUNNING')
                    OR a.actor_id<>e.user_id OR a.scene<>e.service_code OR m.month_start<>e.month_start
                    OR m.actor_id<>e.user_id OR m.scene<>e.service_code OR m.model_name<>e.model_name)))
            """,period)==0;
    }

    private View compare(LocalDate period,String code,Seal frozen,Month live) {
        var data=frozen.data;
        boolean matches=false;
        if(live.issue.isEmpty() && live.version==data.version && live.totals.equals(data.totals)) {
            try { matches=data.equals(capture(period,code,live,data.frozenAt)); }
            catch(OfficeError mismatch) { /* Preserve historical values and signal the difference. */ }
        }
        return view(data.month,data.version,data.licensed,data.totals,frozen,
            matches?"已冻结，原始记录核对一致":"原始记录与冻结账单不一致，请核对独立留存原件",matches);
    }
    private static View view(String month,long version,boolean licensed,PointUsage.Totals t,Seal seal,String reason,boolean matches){
        return new View(month,version,licensed,seal!=null,seal==null && reason.isEmpty(),reason,
            seal==null?"":seal.sha256,seal==null?"":seal.data.frozenAt,t.calls(),t.settled(),t.available(),t.overage(),matches);
    }
}
