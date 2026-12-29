package cn.campus.office.platform;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.FinanceReview.Facts;

/** Single local worker. Never hold a DB transaction or a user session during OCR. */
@Service
@Profile("local")
@EnableScheduling
class FinanceWorker {
    // The launcher keeps the project root as the working directory. Like the
    // Nexus config key, bind cached facts to the implementation, not credentials.
    static final String VERSION=engineVersion();
    private static String engineVersion() {
        var key=new ByteArrayOutputStream();
        try {
            for(String path:List.of("services/paddle_ocr/model_manifest.json","services/paddle_ocr/engine.py",
                "services/"+LocalDocumentProcess.OCR_LOCK,"services/risk/recognize.py",
                "services/risk/finance_fields.py","services/risk/finance_worker.py"))
                key.writeBytes(OfficeStore.digest(Files.readAllBytes(Path.of(path))));
            return HexFormat.of().formatHex(OfficeStore.digest(key.toByteArray()));
        } catch(IOException missing) { return "unavailable"; }
    }
    private final OfficeStore store;
    private final ObjectMapper mapper;
    private final JointWorker joint;
    FinanceWorker(OfficeStore store,ObjectMapper mapper,JointWorker joint) {
        this.store=store; this.mapper=mapper; this.joint=joint;
    }

    static boolean eligible(String code) {
        return !Set.of("contract","application_a","application_b","application_c","approval","purchase_approval",
            "minutes","itinerary").contains(code);
    }

    /** Called inside the submit or finance retry transaction. Old successes remain immutable. */
    void enqueue(long revision) {
        var db=store.db;
        record Input(long id,long ruleId,byte[] hash,String code) {}
        var inputs=db.query("""
            SELECT t.id,c.rule_version_id,t.content_sha256,t.material_code
            FROM campus_attachment t JOIN campus_claim_revision c ON t.school_id=c.school_id AND t.revision_id=c.id
            WHERE t.school_id=1 AND c.id=? ORDER BY t.id
            """,(r,n)->new Input(r.getLong(1),r.getLong(2),r.getBytes(3),r.getString(4)),revision);
        for(var input:inputs) {
            var state=eligible(input.code)?"queued":"skipped";
            int changed=db.update("""
                UPDATE campus_finance_review SET state=?,engine_version=?,error_code=NULL,cached=FALSE,
                    result_json=NULL,invoice_code=NULL,invoice_number=NULL,text_digest=NULL
                WHERE school_id=1 AND attachment_id=? AND state NOT IN ('queued','running')
                  AND (state='failed' OR engine_version<>?)
                  AND NOT EXISTS (SELECT 1 FROM campus_voucher_edit x
                    WHERE x.school_id=1 AND x.attachment_id=campus_finance_review.attachment_id)
                """,state,VERSION,input.id,VERSION);
            if(changed==0) db.update("""
                INSERT INTO campus_finance_review(school_id,revision_id,attachment_id,rule_version_id,
                    content_sha256,material_code,engine_version,state) VALUES(1,?,?,?,?,?,?,?)
                ON DUPLICATE KEY UPDATE id=id
                """,revision,input.id,input.ruleId,input.hash,input.code,VERSION,state);
        }
    }
    private record Job(long id,int attempt,byte[] hash,String code,String name,byte[] payload,long attachment) {}
    private record Outcome(Facts facts,String error,boolean cached) {
        static Outcome failed(String error) { return new Outcome(null,error,false); }
    }
    @Scheduled(fixedDelay=1100,initialDelay=3500)
    public void poll() {
        LocalDocumentProcess.poll(LocalDocumentProcess.Queue.FINANCE,this::process);
    }
    private void process() {
        var db=store.db;
        // Interrupted workers lose their lease. Only the matching attempt may write a result.
        db.update("""
            UPDATE campus_finance_review SET state='failed',error_code='timeout'
            WHERE school_id=1 AND state='running' AND updated_at<TIMESTAMPADD(SECOND,-140,CURRENT_TIMESTAMP(3))
            """);
        var ids=db.queryForList("""
            SELECT id FROM campus_finance_review WHERE school_id=1 AND state='queued' ORDER BY id LIMIT 1
            """,Long.class);
        if(ids.isEmpty()) return;
        long id=ids.getFirst();
        if(db.update("""
            UPDATE campus_finance_review SET state='running',attempt=attempt+1,engine_version=?
            WHERE school_id=1 AND id=? AND state='queued'
            """,VERSION,id)!=1) return;
        var jobs=db.query("""
            SELECT q.id,q.attempt,q.content_sha256,q.material_code,u.file_name,u.payload,t.id
            FROM campus_finance_review q
            JOIN campus_attachment t ON t.id=q.attachment_id AND t.school_id=q.school_id AND t.revision_id=q.revision_id
              AND t.material_code=q.material_code AND t.content_sha256=q.content_sha256
            JOIN campus_upload u ON u.school_id=q.school_id AND u.object_key=t.object_key AND u.content_sha256=q.content_sha256
            WHERE q.school_id=1 AND q.id=?
            """,(r,i)->new Job(id,r.getInt(2),r.getBytes(3),r.getString(4),r.getString(5),r.getBytes(6),r.getLong(7)),id);
        if(jobs.isEmpty()) {
            db.update("""
                UPDATE campus_finance_review SET state='failed',error_code='source_changed'
                WHERE school_id=1 AND id=? AND state='running'
                """,id);
            return;
        }
        var job=jobs.getFirst();
        Outcome outcome;
        try { outcome=recognize(job); }
        catch(PreflightEngine.Failure e) { outcome=Outcome.failed(e.code); }
        catch(InterruptedException e) { Thread.currentThread().interrupt(); outcome=Outcome.failed("timeout"); }
        catch(IOException | RuntimeException e) { outcome=Outcome.failed("recognition_failed"); }
        save(job.id,job.attempt,outcome);
    }

    private boolean save(long id,int attempt,Outcome outcome) {
        var data=outcome.facts;
        return store.db.update("""
            UPDATE campus_finance_review SET state=?,cached=?,error_code=?,result_json=?,text_digest=?,invoice_number=?,invoice_code=?
            WHERE school_id=1 AND id=? AND attempt=? AND state='running'
            """,data==null?"failed":"ready",outcome.cached,outcome.error,
            data==null?null:mapper.writeValueAsString(data),data==null?null:data.textDigest(),
            data==null?null:data.invoiceNumber(),data==null?null:data.invoiceCode(),id,attempt)==1;
    }

    boolean promote(long revision,long attachment,byte[] hash,String code,Facts facts) {
        var db=store.db;
        int started=db.update("""
            UPDATE campus_finance_review SET state='running',attempt=1
            WHERE school_id=1 AND revision_id=? AND attachment_id=? AND content_sha256=? AND material_code=?
                AND engine_version=? AND state='queued' AND attempt=0
            """,revision,attachment,hash,code,VERSION);
        if(started!=1) return false;
        long id=db.queryForObject("""
            SELECT id FROM campus_finance_review WHERE school_id=1 AND revision_id=? AND attachment_id=?
            """,Long.class,revision,attachment);
        if(!save(id,1,new Outcome(facts,null,true))) throw OfficeError.conflict("票据任务已变化，请重新提交");
        return true;
    }

    private Outcome recognize(Job job) throws IOException,InterruptedException {
        if("unavailable".equals(VERSION)) return Outcome.failed("unavailable");
        if(!Arrays.equals(OfficeStore.digest(job.payload),job.hash)) return Outcome.failed("source_changed");
        AttachmentsApi.mediaType(job.name,job.payload);
        // Adapted from Nexus K intelligence/cache.py. Only reuse extracted facts, never
        // copy a prior decision, claim ID, claim amount, duplicate check or price threshold.
        var existing=store.db.queryForList("""
            SELECT result_json FROM campus_finance_review
            WHERE school_id=1 AND content_sha256=? AND material_code=? AND engine_version=? AND state='ready'
            ORDER BY id DESC LIMIT 1
            """,String.class,job.hash,job.code,VERSION);
        if(!existing.isEmpty()) {
            var facts=mapper.readValue(existing.getFirst(),Facts.class);
            if(facts.valid()) return new Outcome(facts,null,true);
        }
        var result=extract(job.code,job.payload,job.hash);
        joint.share(result.joint(),job.attachment,job.hash);
        return new Outcome(result.voucher(),null,false);
    }

    PreflightEngine.Extraction extract(String code,byte[] payload,byte[] hash) throws IOException,InterruptedException {
        var result=PreflightEngine.run(mapper,LocalDocumentProcess.Mode.FINANCE,code,payload);
        var extra=joint.detach(result,hash);
        var facts=mapper.treeToValue(result,Facts.class);
        if(facts==null || !facts.valid()) throw new PreflightEngine.Failure("invalid_evidence");
        return new PreflightEngine.Extraction(facts,null,facts.pages(),facts.engine(),extra);
    }
}
