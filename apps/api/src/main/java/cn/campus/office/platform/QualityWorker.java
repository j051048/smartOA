package cn.campus.office.platform;

import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.QualityReview.*;
import cn.campus.office.ai.CampusAiGateway;

/** At most one paired run at a time. Never replay an interrupted paid request. */
@Service @Profile("local")
class QualityWorker {
    private final JdbcTemplate db;
    private final ModelMeter meter;
    private final QualityService service;
    private final ObjectMapper json;
    private final CampusAiGateway gateway;
    private final AtomicBoolean busy=new AtomicBoolean();
    QualityWorker(OfficeStore store,ModelMeter meter,QualityService service,ObjectMapper json,CampusAiGateway gateway) {
        db=store.db; this.meter=meter; this.service=service; this.json=json; this.gateway=gateway;
    }

    @Scheduled(initialDelay=3200,fixedDelay=1200)
    public void poll() {
        if(busy.get()) return;
        db.update("""
            UPDATE campus_quality_run SET state='FAILED',message='评测中断，请核对调用日志再重试'
            WHERE school_id=1 AND state IN ('RUNNING','QUEUED') AND updated_at<TIMESTAMPADD(SECOND,-210,UTC_TIMESTAMP(3))
            """);
        var queued=db.queryForList("SELECT id FROM campus_quality_run WHERE school_id=1 AND state='QUEUED' ORDER BY id LIMIT 1",Long.class);
        if(queued.isEmpty() || !busy.compareAndSet(false,true)) return;
        long id=queued.getFirst();
        try {
            Thread.startVirtualThread(()->{
                try {
                    if(db.update("UPDATE campus_quality_run SET state='RUNNING' WHERE school_id=1 AND id=? AND state='QUEUED'",id)==1)
                        process(id);
                } catch(RuntimeException interrupted) {
                    db.update("""
                        UPDATE campus_quality_run SET state='FAILED',message='配置、权限或标准集变动，或任务中断。请核对后重试'
                        WHERE school_id=1 AND id=? AND state='RUNNING'
                        """,id);
                } finally { busy.set(false); }
            });
        } catch(RuntimeException unavailable) { busy.set(false); }
    }
    private boolean save(long id,List<Result> results,String state,String message) {
        return db.update("""
            UPDATE campus_quality_run SET results_json=?,state=?,message=?
            WHERE school_id=1 AND id=? AND state='RUNNING'
            """,json.writeValueAsString(results),state,message,id)==1;
    }
    private void process(long id) {
        var row=service.row(id);
        var plan=row.plan();
        var results=new ArrayList<Result>();
        for(var sample:plan.samples()) {
            var pair=plan.pairs().stream().filter(p->p.scene().equals(sample.scene())).findFirst().orElseThrow();
            for(boolean candidate:List.of(false,true)) {
                var side=candidate?pair.candidate():pair.baseline();
                var p=side.provider();
                // Allow one rate window to clear. Do not compete with queued business advice.
                for(int n=0;n<65 && (!gateway.available(p.slot(),p.model()) ||
                    db.queryForObject("SELECT EXISTS(SELECT 1 FROM campus_ai_advice WHERE school_id=1 AND state='queued')",Boolean.class));n++){
                    if(!gateway.enabled()) throw OfficeError.forbidden();
                    try { Thread.sleep(1000); }
                    catch(InterruptedException e) { Thread.currentThread().interrupt(); throw OfficeError.forbidden(); }
                }
                var measured=meter.trial(row.owner(),id,sample.id(),candidate,sample.request(),
                    ()->service.recheck(row,pair,side));
                var result=Result.from(measured,sample,p);
                results.add(result);
                if(result.positive()==null) {
                    save(id,results,"FAILED","BUDGET".equals(result.status())?"预算不足，评测已停止":"调用失败，评测不完整，禁止发布");
                    return;
                }
                if(!save(id,results,"RUNNING","")) return;
            }
        }
        var warning=QualityReview.alert(service.row(id).items());
        save(id,results,warning.isEmpty()?"PASSED":"ALERT",warning.isEmpty()?"全部评测场景达标":warning+(plan.upgrade()==null?"":"，禁止发布"));
    }
}
