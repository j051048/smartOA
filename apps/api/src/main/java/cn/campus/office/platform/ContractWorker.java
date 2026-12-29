package cn.campus.office.platform;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.ContractReview.Analysis;
import static cn.campus.office.platform.OfficeError.*;

@Profile("local")
@Service
class ContractWorker {
    private final OfficeStore store;
    private final ObjectMapper mapper;
    private final TransactionTemplate tx;
    private final RiskPolicies policies;
    private final JointWorker joint;
    ContractWorker(OfficeStore store,ObjectMapper mapper,TransactionTemplate tx,RiskPolicies policies,JointWorker joint) {
        this.joint=joint;
        this.store=store; this.mapper=mapper; this.tx=tx; this.policies=policies;
    }
    static final String VERSION=version();
    private static String version() {
        var key=new ByteArrayOutputStream();
        try {
            for(String file:List.of("paddle_ocr/model_manifest.json","paddle_ocr/engine.py",LocalDocumentProcess.OCR_LOCK,
                "risk/recognize.py","risk/contract_worker.py","risk/contract_pages.py","risk/contract_agent.py","risk/contract_runtime.py"))
                key.writeBytes(OfficeStore.digest(Files.readAllBytes(Path.of("services",file))));
            return HexFormat.of().formatHex(OfficeStore.digest(key.toByteArray()));
        } catch(IOException missing) { return "unavailable"; }
    }

    // Caller has just created or locked the revision. Retrying never changes a reviewed report.
    void enqueue(long revision) {
        String engine=version(policies.forClaim(revision));
        record Attachment(long id,long rule,byte[] digest,Long task,boolean retry) {}
        var db=store.db;
        var files=db.query("""
            SELECT a.id,c.rule_version_id,a.content_sha256,r.task_id,
                   (d.task_id IS NULL AND q.state='failed') AS retryable
            FROM campus_attachment a JOIN campus_claim_revision c ON c.school_id=a.school_id AND c.id=a.revision_id
            LEFT JOIN campus_contract_report r ON r.school_id=a.school_id AND r.attachment_id=a.id
            LEFT JOIN campus_risk_task q ON q.school_id=r.school_id AND q.id=r.task_id
            LEFT JOIN campus_contract_disposition d ON d.school_id=r.school_id AND d.task_id=r.task_id
            WHERE a.school_id=1 AND a.revision_id=? AND a.material_code='contract' ORDER BY a.id
            """,(r,n)->new Attachment(r.getLong(1),r.getLong(2),r.getBytes(3),r.getObject(4,Long.class),r.getBoolean(5)),revision);
        for(var file:files) {
            if(file.task==null) {
                db.update("""
                    INSERT INTO campus_risk_task(school_id,revision_id,attachment_id,rule_version_id,kind,engine_version)
                    VALUES(1,?,?,?,'contract',?)
                    """,revision,file.id,file.rule,engine);
                db.update("""
                    INSERT INTO campus_contract_report(task_id,school_id,attachment_id,revision_id,source_sha256)
                    VALUES(?,1,?,?,?)
                    """,store.insertedId(),file.id,revision,file.digest);
            } else if(file.retry) {
                db.update("""
                    UPDATE campus_risk_task SET state='queued',engine_version=?,available_at=CURRENT_TIMESTAMP(3)
                    WHERE school_id=1 AND id=? AND state='failed' AND kind='contract'
                    """,engine,file.task);
            }
        }
    }

    record Source(long attachment,long revision,byte[] digest,String name,byte[] body) {}
    Source source(long revision,long upload) {
        var result=store.db.query("""
            SELECT a.id,c.id,a.content_sha256,u.file_name,u.payload FROM campus_claim_revision c
            JOIN campus_attachment a ON a.school_id=c.school_id AND a.revision_id=c.id
            JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key AND u.content_sha256=a.content_sha256
            JOIN campus_contract_report r ON r.school_id=a.school_id AND r.attachment_id=a.id AND r.source_sha256=a.content_sha256
            WHERE c.school_id=1 AND c.id=? AND u.id=? AND a.material_code='contract'
            """,(rs,n)->new Source(rs.getLong(1),rs.getLong(2),rs.getBytes(3),rs.getString(4),rs.getBytes(5)),revision,upload)
            .stream().findFirst().orElseThrow(OfficeError::forbidden);
        if(!Arrays.equals(OfficeStore.digest(result.body),result.digest)) throw conflict("合同原件校验失败");
        AttachmentsApi.mediaType(result.name,result.body);
        return result;
    }

    private record Task(long id,long revision,long upload,long rule,int attempt) {}
    private static String version(RiskPolicies.Policy policy) { return VERSION+"-risk-"+policy.version(); }
    private record Produced(String engine,int pages,Analysis analysis,String digest,List<ScanFields.Suggestion> scan) {
        Produced(String engine,int pages,Analysis analysis,String digest) {
            this(engine,pages,analysis,digest,List.of());
        }
    }
    private record Outcome(Produced result,boolean cached,String error) {
        static Outcome failed(String code) { return new Outcome(null,false,code); }
    }

    @Scheduled(fixedDelay=1000,initialDelay=3500)
    public void poll() {
        LocalDocumentProcess.poll(LocalDocumentProcess.Queue.CONTRACT,this::process);
    }
    private void process() {
        var db=store.db;
        db.update("""
            UPDATE campus_risk_task SET state='failed' WHERE school_id=1 AND kind='contract'
              AND state='running' AND updated_at<TIMESTAMPADD(SECOND,-340,CURRENT_TIMESTAMP(3))
            """);
        var ready=db.query("""
            SELECT q.id,q.revision_id,u.id,q.rule_version_id,q.attempt_count
              FROM campus_risk_task q
              JOIN campus_contract_report r ON r.task_id=q.id AND r.school_id=q.school_id AND r.revision_id=q.revision_id
              JOIN campus_attachment a ON a.school_id=q.school_id AND a.id=q.attachment_id AND r.attachment_id=a.id
              JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key
              WHERE q.school_id=1 AND q.kind='contract' AND q.state='queued'
              ORDER BY q.id LIMIT 1
            """,(rs,n)->new Task(rs.getLong(1),rs.getLong(2),rs.getLong(3),rs.getLong(4),rs.getInt(5)+1));
        if(ready.isEmpty()) return;
        var job=ready.getFirst();
        var policy=policies.forClaim(job.revision);
        if(db.update("""
            UPDATE campus_risk_task SET engine_version=?,state='running',attempt_count=attempt_count+1
             WHERE school_id=1 AND id=? AND state='queued' AND attempt_count=?
            """,version(policy),job.id,job.attempt-1)!=1) return;
        Outcome result=execute(job,policy);
        tx.executeWithoutResult(status->save(job.id,job.attempt,result));
    }

    private Outcome execute(Task job,RiskPolicies.Policy policy) {
        try {
            if(VERSION.equals("unavailable")) return Outcome.failed("unavailable");
            var file=source(job.revision,job.upload);
            String digest=HexFormat.of().formatHex(file.digest);
            // Only analysis can be reused. Reviews, claim amount and visibility always belong to this submission.
            var cached=store.db.query("""
                SELECT r.engine,r.pages,r.analysis FROM campus_contract_report r
                JOIN campus_risk_task q ON q.school_id=r.school_id AND q.id=r.task_id
                WHERE r.school_id=1 AND r.source_sha256=? AND q.engine_version=? AND q.kind='contract'
                  AND q.state='succeeded' AND q.rule_version_id=? ORDER BY q.id DESC LIMIT 1
                """,(rs,n)->new Produced(rs.getString(1),rs.getInt(2),
                    mapper.readValue(rs.getString(3),Analysis.class),digest),file.digest,version(policy),job.rule);
            if(!cached.isEmpty() && cached.getFirst().analysis.valid(cached.getFirst().pages))
                return new Outcome(cached.getFirst(),true,null);
            var result=extract(file.body,file.digest,policy);
            joint.share(result.joint(),file.attachment,file.digest);
            return new Outcome(new Produced(result.engine(),result.pages(),result.contract(),digest),false,null);
        } catch(OfficeError denied) { return Outcome.failed("source_changed"); }
        catch(PreflightEngine.Failure e) { return Outcome.failed(e.code); }
        catch(InterruptedException interrupted) { Thread.currentThread().interrupt(); return Outcome.failed("timeout"); }
        catch(IOException | RuntimeException error) { return Outcome.failed("recognition_failed"); }
    }

    PreflightEngine.Extraction extract(byte[] body,byte[] hash,RiskPolicies.Policy policy) throws IOException,InterruptedException {
        byte[] frame=RiskPolicies.frame(mapper.writeValueAsBytes(policy.contract()),body);
        var json=PreflightEngine.run(mapper,LocalDocumentProcess.Mode.CONTRACT,"joint_policy",frame);
        var extra=joint.detach(json,hash);
        var result=mapper.treeToValue(json,Produced.class);
        if(result==null || !HexFormat.of().formatHex(hash).equals(result.digest)
            || result.engine==null || result.engine.isBlank() || result.engine.length()>180
            || result.analysis==null || !result.analysis.valid(result.pages)) throw new PreflightEngine.Failure("invalid_evidence");
        return new PreflightEngine.Extraction(null,result.analysis,result.pages,result.engine,extra,result.scan);
    }

    boolean promote(long revision,long attachment,byte[] hash,PreflightEngine.Extraction result) {
        String engine=version(policies.forClaim(revision));
        var db=store.db;
        var tasks=db.queryForList("""
            SELECT q.id FROM campus_risk_task q
            JOIN campus_contract_report r ON r.school_id=q.school_id AND r.task_id=q.id
                AND r.revision_id=q.revision_id AND r.attachment_id=q.attachment_id
            WHERE q.school_id=1 AND q.revision_id=? AND q.attachment_id=? AND r.source_sha256=?
                AND q.kind='contract' AND q.engine_version=? AND q.state='queued' AND q.attempt_count=0
            FOR UPDATE
            """,Long.class,revision,attachment,hash,engine);
        if(tasks.size()!=1) return false;
        long task=tasks.getFirst();
        if(db.update("""
            UPDATE campus_risk_task SET state='running',attempt_count=1
            WHERE school_id=1 AND id=? AND state='queued' AND attempt_count=0
            """,task)!=1) return false;
        var original=new Produced(result.engine(),result.pages(),result.contract(),HexFormat.of().formatHex(hash));
        if(!save(task,1,new Outcome(original,true,null))) throw conflict("合同任务已变化，请重新提交");
        return true;
    }

    private boolean save(long id,int attempt,Outcome outcome) {
        var result=outcome.result;
        boolean warning=result!=null && result.analysis.findings().stream()
            .anyMatch(f->Set.of("high","medium").contains(f.level()));
        if(store.db.update("""
            UPDATE campus_risk_task SET state=?,review_status=?,result_object_key=?
            WHERE school_id=1 AND id=? AND state='running' AND attempt_count=?
            """,result==null?"failed":"succeeded",warning?"warning":"manual_review",
            result==null?null:"campus_contract_report/"+id,id,attempt)!=1) return false;
        store.db.update("""
            UPDATE campus_contract_report SET engine=?,pages=?,analysis=?,cached=?,error_code=?
            WHERE school_id=1 AND task_id=?
            """,result==null?null:result.engine,result==null?null:result.pages,
            result==null?null:mapper.writeValueAsString(result.analysis),outcome.cached,outcome.error,id);
        return true;
    }
}
