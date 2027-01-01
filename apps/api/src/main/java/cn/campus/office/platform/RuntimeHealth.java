package cn.campus.office.platform;

import cn.campus.office.risk.ReceiptPreview;
import java.io.IOException;
import java.nio.file.*;
import java.time.Instant;
import java.util.*;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** Internal dependency and backlog alerts. Never send school data, exceptions or addresses to a third party. */
@RestController @Profile("local")
class RuntimeHealth {
    private static final Logger LOG=LoggerFactory.getLogger(RuntimeHealth.class);
    record Queue(String code,long queued,long running,long failed,long oldestSeconds) {}
    record Report(String checkedAt,String status,boolean database,boolean risk,boolean ocr,
                  List<String> alerts,List<Queue> queues,RuntimeMetrics.Performance performance,
                  RuntimeMetrics.Forms forms,Experience experience) {}
    record Experience(long archived,Long meanSeconds,long decided,long returned,long vouchers,long corrected) {}
    private RuntimeMetrics metrics;
    private JdbcTemplate office;
    private final Supplier<List<Queue>> queues;
    private final BooleanSupplier risk,ocr;
    private final int ageSeconds,failures;
    private Report latest;
    private final Map<String,Instant> announced=new HashMap<>();
    private Path heartbeat;

    @Autowired
    RuntimeHealth(OfficeStore store,ReceiptPreview risk,RuntimeMetrics metrics,
                  @Value("${CAMPUS_ALERT_QUEUE_AGE_SECONDS:600}") int ageSeconds,
                  @Value("${CAMPUS_ALERT_FAILURES:3}") int failures) {
        this(()->loadQueues(store.db),risk::healthy,LocalDocumentProcess::healthy,ageSeconds,failures);
        this.metrics=metrics; this.office=store.db;
        LOG.info("event=document_worker_config max_concurrency={}",LocalDocumentProcess.MAX_CONCURRENCY);
    }

    RuntimeHealth(Supplier<List<Queue>> queues,BooleanSupplier risk,BooleanSupplier ocr,int ageSeconds,int failures) {
        if(ageSeconds<1 || failures<1) throw new IllegalArgumentException("后台任务告警阈值必须为正整数");
        this.queues=queues; this.risk=risk; this.ocr=ocr;
        this.ageSeconds=ageSeconds; this.failures=failures;
    }

    @GetMapping("/api/v1/admin/runtime-health")
    public Report report(@AuthenticationPrincipal OfficeSecurity.Ticket ticket) {
        if(ticket==null || !ticket.user().enabled() || !ticket.user().has("super_admin")) throw OfficeError.forbidden();
        var now=Instant.now();
        var r=sample(now);
        if(metrics==null)return r;
        Experience experience=null;
        if(r.database())try {
            experience=experience(office);
        } catch(RuntimeException unavailable) {
            LOG.warn("event=runtime_experience_unavailable");
        }
        return new Report(r.checkedAt(),r.status(),r.database(),r.risk(),r.ocr(),r.alerts(),r.queues(),
                r.performance(),metrics.forms(now.toEpochMilli()),experience);
    }

    @Value("${CAMPUS_HEALTH_DIRECTORY:}")
    void heartbeatDirectory(String directory) {
        if(directory.isBlank()) return;
        var path=Path.of(directory);
        if(!path.isAbsolute() || !Files.isDirectory(path,LinkOption.NOFOLLOW_LINKS) || !Files.isWritable(path))
            throw new IllegalArgumentException("运行监测需要可写的专用绝对目录");
        heartbeat=path;
    }

    @Scheduled(initialDelay=12000,fixedDelay=60000)
    public void monitor() {
        var report=sample(Instant.now());
        if(heartbeat==null) return;
        // A local monitor must not need administrator credentials or access to business records.
        try {
            var json=new StringJoiner(",", "{\"at\":"+Instant.parse(report.checkedAt()).toEpochMilli()+heartbeatMetrics(report.performance())+",\"alerts\":[","]}");
            for(var code:report.alerts()) {
                if(!code.matches("database|risk|ocr|(preview|finance|contract|joint)_(slow|failures)"))
                    throw new IOException();
                json.add("\""+code+"\"");
            }
            var temporary=Files.createTempFile(heartbeat,".runtime-",".partial");
            try {
                Files.writeString(temporary,json.toString());
                Files.move(temporary,heartbeat.resolve("runtime-health.json"),
                    StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
            } finally { Files.deleteIfExists(temporary); }
        } catch(IOException | SecurityException unavailable) {
            LOG.warn("event=runtime_heartbeat_failed type={}",unavailable.getClass().getSimpleName());
        }
    }

    // Coalesce dashboard refreshes and the scheduled check. No transaction is held across probes.
    synchronized Report sample(Instant now) {
        if(latest!=null && Instant.parse(latest.checkedAt()).plusSeconds(15).isAfter(now)) return latest;
        var alerts=new ArrayList<String>();
        List<Queue> rows;
        try { rows=queues.get(); }
        catch(RuntimeException failure) {
            alerts.add("database");
            rows=List.of();
        }
        boolean database=alerts.isEmpty();
        boolean riskOk=probe(risk),ocrOk=probe(ocr);
        if(!riskOk) alerts.add("risk");
        if(!ocrOk) alerts.add("ocr");
        for(var row:rows) {
            if(row.oldestSeconds()>=ageSeconds) alerts.add(row.code()+"_slow");
            if(row.failed()>=failures) alerts.add(row.code()+"_failures");
        }
        announced.keySet().removeIf(code->{
            if(alerts.contains(code)) return false;
            LOG.info("event=runtime_recovered code={}",code);
            return true;
        });
        for(var code:alerts) {
            var last=announced.get(code);
            if(last==null || !last.plusSeconds(900).isAfter(now)) {
                LOG.warn("event=runtime_alert code={}",code);
                announced.put(code,now);
            }
        }
        latest=new Report(now.toString(),alerts.isEmpty()?"ok":"degraded",database,riskOk,ocrOk,
            List.copyOf(alerts),List.copyOf(rows),metrics==null?null:metrics.performance(now.toEpochMilli()),null,null);
        return latest;
    }

    // Do not project business metrics to the external heartbeat, even when a school opts in.
    static String heartbeatMetrics(RuntimeMetrics.Performance p){
        if(p==null)return "";
        return ",\"performance\":{\"requests\":"+p.requests()+",\"serverErrors\":"+p.serverErrors()
                +",\"meanMs\":"+p.meanMs()+",\"cpuPercent\":"+p.cpuPercent()+",\"memoryPercent\":"+p.memoryPercent()+"}";
    }

    // These reads are bounded and only run for the school's super administrator.
    private static Experience experience(JdbcTemplate db) {
        return db.query("""
            WITH revisions AS (
              SELECT id,state,created_at FROM campus_claim_revision WHERE school_id=1 ORDER BY id DESC LIMIT 500
            ), claims AS (
              SELECT COUNT(a.revision_id) archived,
                ROUND(AVG(TIMESTAMPDIFF(SECOND,c.created_at,a.archived_at))) mean_seconds,
                COUNT(IF(c.state IN ('approved','rejected'),1,NULL)) decided,
                COUNT(IF(c.state='rejected',1,NULL)) rejected_count
              FROM revisions c LEFT JOIN campus_archive a ON a.school_id=1 AND a.revision_id=c.id
                AND a.archived_at>=c.created_at
            ), recent AS (
              SELECT id FROM campus_material_preview WHERE school_id=1 AND state='ready' ORDER BY id DESC LIMIT 500
            ), vouchers AS (
              SELECT COUNT(*) documents,COUNT(IF(p.effective_json IS NOT NULL,1,NULL)) corrected
              FROM recent r JOIN campus_material_preview p ON p.school_id=1 AND p.id=r.id
              WHERE JSON_UNQUOTE(JSON_EXTRACT(p.result_json,'$.voucher.kind')) IN ('invoice','receipt')
            )
            SELECT c.archived,c.mean_seconds,c.decided,c.rejected_count,v.documents,v.corrected
            FROM claims c CROSS JOIN vouchers v
            """,statement->statement.setQueryTimeout(3),(r,n)->
                new Experience(r.getLong(1),r.getObject(2)==null?null:r.getLong(2),r.getLong(3),
                        r.getLong(4),r.getLong(5),r.getLong(6))).getFirst();
    }

    private static boolean probe(BooleanSupplier source) {
        try { return source.getAsBoolean(); }
        catch(RuntimeException unavailable) { return false; }
    }

    // One read-only statement. Only aggregate the active rows and failures in the last hour.
    private static String counts(String code,String table,String filter) {
        return """
            SELECT '%s',COUNT(IF(state='queued',1,NULL)),COUNT(IF(state='running',1,NULL)),
                   COUNT(IF(state='failed',1,NULL)),
                   COALESCE(TIMESTAMPDIFF(SECOND,MIN(IF(state IN ('queued','running'),updated_at,NULL)),UTC_TIMESTAMP(3)),0)
            FROM %s WHERE school_id=1 %s AND (state IN ('queued','running')
              OR (state='failed' AND updated_at>=TIMESTAMPADD(HOUR,-1,UTC_TIMESTAMP(3))))
            """.formatted(code,table,filter);
    }
    private static final String QUEUE_SQL=String.join(" UNION ALL ",
        counts("preview","campus_material_preview",""),
        counts("finance","campus_finance_review",""),
        counts("contract","campus_risk_task","AND kind='contract'"),
        counts("joint","campus_joint_source",""));
    private static List<Queue> loadQueues(JdbcTemplate db) {
        return db.query(QUEUE_SQL,statement->statement.setQueryTimeout(4),(rs,n)->
            new Queue(rs.getString(1),rs.getLong(2),rs.getLong(3),rs.getLong(4),Math.max(0,rs.getLong(5))));
    }
}
