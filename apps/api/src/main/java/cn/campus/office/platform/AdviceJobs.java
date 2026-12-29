package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.Semaphore;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.ai.CampusAiGateway;
import cn.campus.office.ai.CampusAiProvider.*;

/** One short enqueue transaction, a fenced worker without a DB connection, then a conditional result write. */
@Service @Profile("local")
class AdviceJobs {
    private static final org.slf4j.Logger LOG=LoggerFactory.getLogger(AdviceJobs.class);
    private final OfficeStore store;
    private final AdviceInputs inputs;
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final CampusAiGateway gateway;
    private final ObjectMapper mapper;
    private final Semaphore slots;
    private final List<String> scenes;
    private final String engine;

    AdviceJobs(OfficeStore store,TransactionTemplate tx,CampusAiGateway gateway,ObjectMapper mapper,Environment env,
               AdviceInputs inputs) {
        this.inputs=inputs;
        this.store=store; db=store.db; this.tx=tx; this.gateway=gateway; this.mapper=mapper;
        slots=new Semaphore(gateway.maxConcurrency());
        scenes=env.matchesProfiles("demo")?List.of():Arrays.asList(env.getProperty(
            "CAMPUS_AI_SCENES","guide,contract,voucher,supplement").split(","));
        String configuration="advice-v2/"+env.getProperty("CAMPUS_AI_CHAT_MODEL","")+"/"+env.getProperty("CAMPUS_AI_BASE_URL","");
        engine=HexFormat.of().formatHex(OfficeStore.digest(configuration.getBytes(StandardCharsets.UTF_8)));
    }

    static byte[] fingerprint(AdvicePlan plan,Request request,String engine) {
        return fingerprint(plan.scene(),plan.revision(),request,engine);
    }

    private static byte[] fingerprint(String scene,String revision,Request request,String engine) {
        var key=String.join("\n",engine,scene,revision,request.task().name(),
            new TreeMap<>(request.facts()).toString(),new TreeMap<>(request.signals()).toString());
        return OfficeStore.digest(key.getBytes(StandardCharsets.UTF_8));
    }

    private record Job(String state,String json) {}
    private record Lease(String scene,String json,int attempt,long actor,byte[] hash) {}
    record Projection(String revision,Request request) {}
    // References never leave this database. Rebuild finance projections using live access checks.
    record Target(String engine,String guideVersion,Request guide,Long claimId,Long revision,Long attachmentId) {
        static Target from(String engine,AdvicePlan plan,Request request,Map<String,Object> body) {
            if(plan.scene().equals("guide")) return new Target(engine,plan.revision(),request,null,null,null);
            var fields=new Fields(body);
            return new Target(engine,null,null,fields.id("claimId"),fields.id("revision"),
                plan.scene().equals("contract")?fields.id("attachmentId"):null);
        }
        Map<String,Object> reference(String scene) {
            return scene.equals("contract")?Map.of("scene",scene,"claimId",claimId,"revision",revision,"attachmentId",attachmentId)
                :Map.of("scene",scene,"claimId",claimId,"revision",revision);
        }
    }

    AdvicePlan.Report lookup(long actor,AdvicePlan plan,Map<String,Object> body) {
        if(!plan.enabled() || !scenes.contains(plan.scene()) || !gateway.enabled())
            return plan.local("本次使用本地规则，请结合原件人工核对。");
        try {
            var request=plan.project();
            byte[] hash=fingerprint(plan,request,engine);
            var target=Target.from(engine,plan,request,body);
            Job job=tx.execute(status->findOrStart(actor,plan.scene(),hash,target));
            if(job==null) return plan.local("智能分析繁忙，已保留本地建议，稍后可重试。");
            if(job.state.equals("ready")) {
                var actions=mapper.readValue(job.json,new TypeReference<Map<Field,Advice>>(){});
                return plan.resolved(request,actions);
            }
            if(job.state.equals("fallback")) return plan.local("本次模型分析未完成，按本地规则核对即可。");
            return plan.pending();
        } catch(RuntimeException unavailable) {
            // The optional suggestion store must never interrupt the office workflow.
            LOG.warn("event=ai_advice_fallback scene={} code=queue_unavailable",plan.scene());
            return plan.local("智能分析暂不可用，已保留本地核对结果。");
        }
    }

    private Job findOrStart(long actor,String scene,byte[] hash,Target target) {
        // Same per-user ordering as AgentRuns. Replays do not create a second billable inference.
        db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,actor);
        var matches=db.query("""
            SELECT state,actions_json FROM campus_ai_advice
            WHERE school_id=1 AND actor_id=? AND input_hash=?
              AND (state IN ('queued','running')
                OR (state='ready' AND updated_at>TIMESTAMPADD(HOUR,-24,UTC_TIMESTAMP(3)))
                OR (state='fallback' AND updated_at>TIMESTAMPADD(MINUTE,-3,UTC_TIMESTAMP(3))))
            ORDER BY id DESC LIMIT 1
            """,(r,n)->new Job(r.getString(1),r.getString(2)),actor,hash);
        if(!matches.isEmpty()) return matches.getFirst();
        if(!gateway.available()) return new Job("fallback",null);
        if(store.count("""
            SELECT COUNT(*) FROM campus_ai_advice WHERE school_id=1 AND actor_id=?
            AND created_at>TIMESTAMPADD(HOUR,-1,UTC_TIMESTAMP(3))
            """,actor)>=60 || store.count("""
            SELECT COUNT(*) FROM campus_ai_advice WHERE school_id=1 AND actor_id=? AND state IN ('running','queued')
            """,actor)>=3) return null;
        db.update("""
            INSERT INTO campus_ai_advice(school_id,actor_id,scene,input_hash,request_json) VALUES(1,?,?,?,?)
            """,actor,scene,hash,mapper.writeValueAsString(target));
        long id=store.insertedId();
        store.audit(actor,"ai_advice_request",id);
        return new Job("queued",null);
    }

    @Scheduled(initialDelay=2500,fixedDelay=750)
    public void poll() {
        if(!gateway.enabled() || scenes.isEmpty()) return;
        try {
            db.update("""
                UPDATE campus_ai_advice SET state='fallback',error_code='lease_expired',request_json=NULL
                WHERE school_id=1 AND ((state='running' AND updated_at<TIMESTAMPADD(SECOND,-130,UTC_TIMESTAMP(3)))
                  OR (state='queued' AND created_at<TIMESTAMPADD(SECOND,-90,UTC_TIMESTAMP(3))))
                """);
            int free=slots.availablePermits();
            if(free==0) return;
            var ids=db.queryForList("""
                SELECT id FROM campus_ai_advice WHERE school_id=1 AND state='queued'
                  AND request_json->>'$.engine'=?
                  AND (attempt=0 OR updated_at<TIMESTAMPADD(SECOND,-2,UTC_TIMESTAMP(3)))
                ORDER BY id LIMIT ?
                """,Long.class,engine,free);
            for(long id:ids) {
                if(!slots.tryAcquire()) break;
                try {
                    Thread.startVirtualThread(()->{
                        try { process(id); }
                        catch(RuntimeException unavailable) { LOG.warn("event=ai_advice_fallback code=worker_error"); }
                        finally { slots.release(); }
                    });
                } catch(RuntimeException unavailable) { slots.release(); throw unavailable; }
            }
        } catch(RuntimeException unavailable) { LOG.warn("event=ai_advice_fallback code=queue_unavailable"); }
    }

    private void process(long id) {
        if(db.update("""
            UPDATE campus_ai_advice SET state='running',attempt=attempt+1
            WHERE school_id=1 AND id=? AND state='queued' AND attempt<2
            """,id)!=1) return;
        var job=db.queryForObject("""
            SELECT scene,request_json,attempt,actor_id,input_hash FROM campus_ai_advice WHERE school_id=1 AND id=? AND state='running'
            """,(r,n)->new Lease(r.getString(1),r.getString(2),r.getInt(3),r.getLong(4),r.getBytes(5)),id);
        String scene=job.scene;
        CampusAiGateway.Result result;
        try {
            var target=mapper.readValue(job.json,Target.class);
            if(!engine.equals(target.engine()) || !scenes.contains(scene)) throw OfficeError.forbidden();
            var live=inputs.recheck(job.actor,scene,target);
            if(!Arrays.equals(job.hash,fingerprint(scene,live.revision,live.request,engine))) throw OfficeError.forbidden();
            result=gateway.suggest(live.request);
        } catch(OfficeError lostAccess) {
            result=new CampusAiGateway.Result(CampusAiGateway.Status.DISABLED,Map.of(),0,0);
        } catch(RuntimeException invalid) {
            result=new CampusAiGateway.Result(CampusAiGateway.Status.INVALID,Map.of(),0,0);
        }
        boolean success=result.status()==CampusAiGateway.Status.OK;
        boolean retry=result.status()==CampusAiGateway.Status.UNAVAILABLE && job.attempt==1 && gateway.available();
        int saved=db.update("""
            UPDATE campus_ai_advice SET state=?,request_json=IF(?,request_json,NULL),actions_json=?,error_code=?,
              input_tokens=?,output_tokens=?
            WHERE school_id=1 AND id=? AND state='running' AND attempt=?
            """,retry?"queued":success?"ready":"fallback",retry,
            success?mapper.writeValueAsString(result.advice()):null,retry || success?null:result.status().name(),
            result.inputTokens(),result.outputTokens(),id,job.attempt);
        if(saved==1) LOG.info("event=ai_advice scene={} status={} attempt={} input_tokens={} output_tokens={}",
            scene,result.status(),job.attempt,result.inputTokens(),result.outputTokens());
    }
}
