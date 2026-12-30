package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class AgentRuns {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final AgentCredits credits;
    private final MaterialCatalog catalog;
    private final MaterialPreviews previews;
    private final RiskPolicies policies;
    private final ObjectMapper mapper;
    private final TransactionTemplate tx;
    AgentRuns(OfficeStore store,AgentCredits credits,MaterialCatalog catalog,MaterialPreviews previews,
              RiskPolicies policies,ObjectMapper mapper,TransactionTemplate tx) {
        this.store=store; db=store.db; this.credits=credits; this.catalog=catalog; this.previews=previews;
        this.policies=policies; this.mapper=mapper; this.tx=tx;
    }
    record Run(AgentUsage.Call call,AgentCredits.Wallet wallet,List<String> lines,String error,Long uploadId) {}
    record Input(String request,String code,long price,String text,Long upload) {
        static Input parse(Map<String,Object> data) {
            var f=new Fields(data);
            String code=AgentCredits.find(f.text("agent",16)).code();
            boolean guide=code.equals("guide");
            f.only("requestId","agent","price",guide?"text":"uploadId");
            return new Input(AnnouncementRules.requestId(f),code,f.id("price"),guide?f.text("text",400):"",
                guide?null:f.id("uploadId"));
        }
        byte[] fingerprint() {
            return OfficeStore.digest((code+"\n"+price+"\n"+(upload==null?text:upload)).getBytes(StandardCharsets.UTF_8));
        }
    }
    Run get(Account user,long id) {
        var wallet=credits.desk(user,AnnouncementRules.today());
        return db.query("SELECT "+AgentUsage.COLUMNS+"""
            ,r.result_json,r.failure,p.upload_id FROM campus_agent_run r
            LEFT JOIN campus_material_preview p ON p.school_id=r.school_id AND p.owner_id=r.user_id AND p.id=r.preview_id
            WHERE r.school_id=1 AND r.user_id=? AND r.id=?
            """,(r,n)->{
                var call=AgentUsage.call(r,n);
                if(!AgentCredits.allowed(user,call.agent())) throw forbidden();
                var json=r.getString("result_json");
                List<String> lines=json==null?List.of():Arrays.asList(mapper.readValue(json,String[].class));
                return new Run(call,wallet,lines,r.getString("failure"),r.getObject("upload_id",Long.class));
            },user.id(),id).stream().findFirst().orElseThrow(OfficeError::missing);
    }
    private Run remember(Account user,Input input,long id) {
        db.update("INSERT INTO campus_agent_request(school_id,user_id,request_id,input_hash,run_id) VALUES(1,?,?,?,?)",
            user.id(),input.request,input.fingerprint(),id);
        return get(user,id);
    }

    Run run(Account user,Map<String,Object> data) {
        if(!AgentCredits.member(user)) throw forbidden();
        var input=Input.parse(data);
        if(!AgentCredits.allowed(user,input.code)) throw forbidden();
        // Same lock order as personal previews. Replays do not require the current price or more credit.
        db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,user.id());
        var existing=db.query("""
            SELECT input_hash,run_id FROM campus_agent_request WHERE school_id=1 AND user_id=? AND request_id=?
            """,(r,n)->{
                if(!Arrays.equals(input.fingerprint(),r.getBytes(1))) throw conflict("请求号已使用，请勿更换调用内容");
                return r.getLong(2);
            },user.id(),input.request);
        if(!existing.isEmpty()) return get(user,existing.getFirst());
        var policy=credits.policy();
        var info=policy.info(user,AgentCredits.find(input.code));
        if(!info.enabled()) throw conflict("智能体已停用，仍可人工办理");
        if(input.price!=info.price()) throw conflict("单次积分已变更，请刷新后确认");
        Long preview=null;
        if(input.upload!=null) {
            var context=previews.current();
            var task=previews.start(user,input.upload,input.code,context,null);
            preview=task.id();
            var prior=db.queryForList("""
                SELECT id FROM campus_agent_run WHERE school_id=1 AND user_id=? AND preview_id=?
                AND state IN ('running','success') ORDER BY id DESC LIMIT 1
                """,Long.class,user.id(),preview);
            if(!prior.isEmpty()) return remember(user,input,prior.getFirst());
            if(task.state().equals("failed")) previews.start(user,input.upload,input.code,context,preview);
        }
        var now=Instant.now().truncatedTo(java.time.temporal.ChronoUnit.MILLIS);
        var month=billingMonth(now);
        if(!SchoolPoints.allows(db,month,input.code,false))
            throw conflict("本月学校积分不足或套餐已到期，请联系管理员或使用普通表单");
        credits.charge(user.id(),month,policy.quota(user),info.price());
        db.update("""
            INSERT INTO campus_agent_run(school_id,user_id,person,unit_id,unit_name,month_start,agent_code,charged,preview_id,created_at)
            VALUES(1,?,?,?,?,?,?,?,?,?)
            """,user.id(),user.name(),user.unitId(),user.unitName(),month,input.code,info.price(),preview,Timestamp.from(now));
        long id=store.insertedId();
        SchoolPoints.record(db,"agent",id,month,user.id(),input.code,"",0);
        store.audit(user.id(),"agent_charge",id);
        if(preview==null) finish(id,user.id(),month,info.price(),AgentResult.guide(catalog,input.text));
        return remember(user,input,id);
    }

    static LocalDate billingMonth(Instant started) {
        return started.atZone(AnnouncementRules.ZONE).toLocalDate().withDayOfMonth(1);
    }
    // Kuaiji attempt lifecycle: retain the original period and price. One terminal transition, even after restart.
    private void finish(long id,long user,LocalDate month,long price,AgentResult result) {
        boolean ok=result.error().isEmpty();
        if(db.update("""
            UPDATE campus_agent_run SET state=?,result_json=?,failure=?,finished_at=UTC_TIMESTAMP(3)
            WHERE school_id=1 AND id=? AND state='running'
            """,ok?"success":"refunded",ok?mapper.writeValueAsString(result.lines()):null,result.error(),id)!=1) return;
        if(!ok) credits.refund(user,month,price);
        store.audit(user,ok?"agent_success":"agent_refund",id);
    }
    private record Job(long user,LocalDate month,long price,String code,String state,String error,String json,int risk) {}
    private AgentResult result(Job job) {
        if(!"ready".equals(job.state)) {
            String error="failed".equals(job.state)?job.error:"timeout";
            return AgentResult.fail(job.code.equals("contract")?ContractReview.failure(error):FinanceReview.failure(error));
        }
        var rules=policies.version(job.risk);
        try {
            return AgentResult.document(job.code,mapper.readValue(job.json,PreflightEngine.Extraction.class),rules);
        } catch(RuntimeException invalidEvidence) {
            return AgentResult.fail("结果不完整，请核对原件后重试。");
        }
    }
    // Bounded, durable reconciliation. Closing the page cannot prevent a refund.
    @Scheduled(fixedDelay=1000,initialDelay=2400)
    void settle() {
        var ids=db.queryForList("""
            SELECT r.id FROM campus_agent_run r JOIN campus_material_preview p
            ON p.id=r.preview_id AND p.owner_id=r.user_id AND p.school_id=r.school_id
            WHERE r.school_id=1 AND r.state='running' AND (p.state IN ('ready','failed')
              OR r.created_at<TIMESTAMPADD(MINUTE,-10,UTC_TIMESTAMP(3))) ORDER BY r.id LIMIT 40
            """,Long.class);
        for(long id:ids) tx.executeWithoutResult(status->{
            var rows=db.query("""
                SELECT r.user_id,r.month_start,r.charged,r.agent_code,p.state,p.error_code,p.result_json,p.risk_version
                FROM campus_agent_run r JOIN campus_material_preview p
                ON p.id=r.preview_id AND p.owner_id=r.user_id AND p.school_id=r.school_id
                WHERE r.school_id=1 AND r.id=? AND r.state='running' FOR UPDATE OF r SKIP LOCKED
                """,(r,n)->new Job(r.getLong(1),r.getObject(2,LocalDate.class),r.getLong(3),r.getString(4),r.getString(5),
                    r.getString(6),r.getString(7),r.getInt(8)),id);
            if(rows.isEmpty()) return;
            var job=rows.getFirst();
            finish(id,job.user,job.month,job.price,result(job));
        });
    }
}
