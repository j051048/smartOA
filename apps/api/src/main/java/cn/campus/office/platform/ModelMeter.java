package cn.campus.office.platform;

import java.math.BigDecimal;
import java.time.*;
import java.util.Map;
import java.util.function.Supplier;
import java.util.concurrent.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import cn.campus.office.ai.CampusAiGateway;
import cn.campus.office.ai.CampusAiProvider.Request;
import cn.campus.office.platform.ModelSettings.*;
import static cn.campus.office.platform.OfficeError.*;

/** Nexus enterprise_call_budget admission and accounting pricing, in integer millionths of a fen.
 * Reserve under the school lock, perform I/O outside the transaction, settle exactly once. */
@Service @Profile("local")
class ModelMeter {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final ModelSettings settings;
    private final CampusAiGateway gateway;
    ModelMeter(OfficeStore store,TransactionTemplate template,ModelSettings settings,CampusAiGateway gateway) {
        this.store=store; db=store.db; this.settings=settings; this.gateway=gateway;
        tx=new TransactionTemplate(template.getTransactionManager());
        tx.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
    }
    record Balance(BigDecimal spent,BigDecimal reserved) {
        boolean accepts(Long cents,long hold) {
            if(cents==null) return true;
            return cents>0 && spent.add(reserved).add(BigDecimal.valueOf(hold)).compareTo(BigDecimal.valueOf(cents, -6))<=0;
        }
    }
    record Ticket(long id,Provider provider,boolean admitted,LocalDate month) {}
    record Outcome(long id,String status,String model,int latencyMs,int inputTokens,int outputTokens,String cost) {}
    record Measured(CampusAiGateway.Result result,Outcome outcome) {}

    static String yuan(BigDecimal units) { return units.movePointLeft(8).stripTrailingZeros().toPlainString(); }
    static long cost(Provider p,int input,int output) {
        if(input<0 || input>16384 || output<0 || output>512) throw new IllegalArgumentException("Invalid verified model usage");
        return p.inputPrice()*input+p.outputPrice()*output;
    }
    static Balance balance(JdbcTemplate db,LocalDate month) {
        return db.queryForObject("""
            SELECT COALESCE(SUM(cost_units),0),COALESCE(SUM(reserved_units),0)
            FROM campus_model_call WHERE school_id=1 AND month_start=?
            """,(r,n)->new Balance(r.getBigDecimal(1),r.getBigDecimal(2)),month);
    }

    private Ticket reserve(long user,Long job,int attempt,String scene,Binding binding) {
        var p=binding.provider();
        var month=AnnouncementRules.today().withDayOfMonth(1);
        long hold=cost(p,16384,512);
        boolean admitted=(binding.monthlyCents()==null || balance(db,month).accepts(binding.monthlyCents(),hold))
            && (job==null || attempt>1 || SchoolPoints.allows(db,month,scene,true));
        db.update("""
            INSERT INTO campus_model_call(school_id,actor_id,advice_id,attempt,scene,provider_slot,provider_name,
                model_name,version_no,month_start,input_price,output_price,reserved_units,status_code,finished_at)
            VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?,IF(?,NULL,UTC_TIMESTAMP(3)))
            """,user,job,attempt,scene,p.slot(),p.name(),p.model(),binding.version(),month,p.inputPrice(),p.outputPrice(),
            admitted?hold:0,admitted?"RUNNING":"BUDGET",admitted);
        return new Ticket(store.insertedId(),p,admitted,month);
    }

    private Measured send(Ticket ticket,Request request,CampusAiGateway.Charge charge) {
        var p=ticket.provider();
        if(!ticket.admitted()) return new Measured(new CampusAiGateway.Result(CampusAiGateway.Status.BUSY,Map.of(),0,0),
            new Outcome(ticket.id(),"BUDGET",p.model(),0,0,0,"0"));
        long start=System.nanoTime();
        CampusAiGateway.Result result;
        try {
            result=charge!=null?gateway.suggest(charge,request):
                request==null?gateway.probe(p.slot(),p.model()):gateway.suggest(p.slot(),p.model(),request);
        } catch(RuntimeException unavailable) {
            result=new CampusAiGateway.Result(CampusAiGateway.Status.UNAVAILABLE,Map.of(),0,0);
        }
        int latency=(int)Math.min(Integer.MAX_VALUE,TimeUnit.NANOSECONDS.toMillis(System.nanoTime()-start));
        long amount=cost(p,result.inputTokens(),result.outputTokens());
        String status=result.status().name();
        int settled=db.update("""
            UPDATE campus_model_call SET status_code=?,latency_ms=?,input_tokens=?,output_tokens=?,
                reserved_units=0,cost_units=?,finished_at=UTC_TIMESTAMP(3)
            WHERE school_id=1 AND id=? AND status_code='RUNNING'
            """,status,latency,result.inputTokens(),result.outputTokens(),amount,ticket.id());
        if(settled!=1) throw conflict("模型任务已失效，请重新核对");
        return new Measured(result,new Outcome(ticket.id,status,p.model(),latency,result.inputTokens(),result.outputTokens(),
            yuan(BigDecimal.valueOf(amount))));
    }

    private record Admission(Ticket ticket,Request request,CampusAiGateway.Charge charge) {}
    private CampusAiGateway.Charge charge(long job,long user,String scene) {
        // Join the original event, not the latest plan. A concurrent top-up or retry cannot reprice it.
        var found=db.query("""
            SELECT s.code,e.month_start,g.serial,p.input_price,p.output_price
            FROM campus_point_event e
            JOIN campus_school s ON s.id=e.school_id
            JOIN campus_point_plan p ON p.school_id=e.school_id AND p.month_start=e.month_start AND p.version_no=e.version_no
            JOIN campus_license_grant g ON g.school_id=e.school_id AND g.month_start=e.month_start AND g.kind='plan'
            WHERE e.school_id=1 AND e.source_type='model' AND e.source_id=? AND e.user_id=? AND e.service_code=?
            """,(r,n)->new CampusAiGateway.Charge(r.getString(1),YearMonth.from(r.getObject(2,LocalDate.class)).toString(),
                    r.getString(3),job,scene,r.getLong(4),r.getLong(5)),job,user,scene);
        if(found.size()!=1)throw conflict("当月授权记录不完整，暂时使用本地审核");
        return found.getFirst();
    }
    Measured analyze(long user,long job,int attempt,String scene,Binding binding,Supplier<Request> project) {
        var admission=tx.execute(t->{
            db.queryForObject("SELECT id FROM campus_school WHERE id=1 FOR UPDATE",Long.class);
            // Re-read the assignment and switches AFTER locking, so an administrator's prior change wins.
            var live=settings.route(scene);
            if(live==null || !binding.engine().equals(live.engine())) throw forbidden();
            var request=project.get();
            var ticket=reserve(user,job,attempt,scene,live);
            if(attempt==1 && ticket.admitted())
                SchoolPoints.record(db,"model",job,ticket.month(),user,scene,ticket.provider().model(),request.facts().size());
            return new Admission(ticket,request,settings.companyManaged()&&ticket.admitted()?charge(job,user,scene):null);
        });
        return send(admission.ticket,admission.request,admission.charge);
    }

    // Reserve and link each trial in the same transaction. A duplicate pair cannot spend twice.
    Measured trial(long actor,long run,long sample,boolean candidate,Request request,Supplier<Binding> check) {
        if(settings.companyManaged())throw forbidden();
        var ticket=tx.execute(t->{
            db.queryForObject("SELECT id FROM campus_school WHERE id=1 FOR UPDATE",Long.class);
            ModelSettings.requireAdmin(store.user(actor));
            var binding=check.get();
            var reserved=reserve(actor,null,1,"probe",binding);
            db.update("""
                INSERT INTO campus_quality_charge(call_id,school_id,run_id,sample_id,candidate)
                VALUES(?,1,?,?,?)
                """,reserved.id,run,sample,candidate);
            return reserved;
        });
        return send(ticket,request,null);
    }

    Outcome probe(String token,Map<String,Object> body) {
        if(settings.companyManaged())throw forbidden();
        var f=new Fields(body).only("version","slot");
        String slot=f.text("slot",16);
        long version=f.id("version");
        var ticket=tx.execute(t->{
            var actor=store.writing(token,true);
            ModelSettings.requireAdmin(actor);
            var rev=settings.current();
            if(rev.version()!=version) throw conflict("配置已变化，请刷新后重试");
            var binding=settings.bind(rev,slot);
            if(binding==null) throw conflict("请先启用服务端连接及供应商，并保存可用模型");
            if(store.count("""
                SELECT COUNT(*) FROM campus_model_call m WHERE school_id=1 AND actor_id=? AND scene='probe'
                  AND NOT EXISTS (SELECT 1 FROM campus_quality_charge q WHERE q.call_id=m.id)
                  AND created_at>TIMESTAMPADD(MINUTE,-1,UTC_TIMESTAMP(3))
                """,actor.id())>=10) throw conflict("连接测试过于频繁，请稍后重试");
            var reserved=reserve(actor.id(),null,1,"probe",binding);
            store.audit(actor.id(),"model_probe",reserved.id);
            return reserved;
        });
        // The gateway rejects HTTP request and transaction contexts, including connection tests.
        var task=new FutureTask<>(()->send(ticket,null,null).outcome());
        Thread.startVirtualThread(task);
        try { return task.get(12,TimeUnit.SECONDS); }
        catch(InterruptedException e) { Thread.currentThread().interrupt(); throw conflict("测试中断，请查看调用日志"); }
        catch(ExecutionException | TimeoutException e) { throw conflict("暂未取得测试结果，请查看调用日志"); }
    }

    @Scheduled(initialDelay=5000,fixedDelay=60000)
    public void expire() {
        // Restarting with AI disabled must not leave outstanding school points on hold.
        if(!gateway.enabled() && settings.companyManaged())AdviceJobs.expire(db);
        db.update("""
            UPDATE campus_model_call SET status_code='EXPIRED',reserved_units=0,finished_at=UTC_TIMESTAMP(3)
              WHERE school_id=1 AND status_code='RUNNING' AND created_at<TIMESTAMPADD(SECOND,-150,UTC_TIMESTAMP(3))
            """);
    }
}
