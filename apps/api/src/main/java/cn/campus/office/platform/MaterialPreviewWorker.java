package cn.campus.office.platform;

import java.io.IOException;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;

@Service @Profile("local")
class MaterialPreviewWorker {
    private final OfficeStore store;
    private final RiskPolicies policies;
    private final PreflightEngine engine;
    private final ObjectMapper mapper;
    MaterialPreviewWorker(OfficeStore store,RiskPolicies policies,PreflightEngine engine,ObjectMapper mapper) {
        this.store=store; this.policies=policies; this.engine=engine; this.mapper=mapper;
    }
    // Each queue has one consumer. Run OCR outside the web request, transactions and JDBC leases.
    @Scheduled(fixedDelay=750,initialDelay=2200)
    public void vouchers() { LocalDocumentProcess.poll(LocalDocumentProcess.Queue.VOUCHER,()->process("pdf")); }
    @Scheduled(fixedDelay=750,initialDelay=2300)
    public void contracts() { LocalDocumentProcess.poll(LocalDocumentProcess.Queue.PREVIEW_CONTRACT,()->process("contract")); }

    @Scheduled(fixedDelay=750,initialDelay=2400)
    public void images() { LocalDocumentProcess.poll(LocalDocumentProcess.Queue.IMAGE,()->process("image")); }

    @Scheduled(fixedDelay=30000,initialDelay=2500)
    public void recover() {
        store.db.update("""
            UPDATE campus_material_preview SET state='failed',error_code='timeout'
            WHERE school_id=1 AND state='running' AND updated_at<TIMESTAMPADD(SECOND,-450,UTC_TIMESTAMP(3))
            """);
    }

    private record Job(long id,int attempt,String code,int risk,byte[] hash,String version) {}
    private record File(String name,byte[] bytes) {}
    private void process(String lane) {
        var db=store.db;
        var jobs=db.query("""
            SELECT p.id,p.attempt,p.material_code,p.risk_version,p.content_sha256,p.engine_version
            FROM campus_material_preview p
            LEFT JOIN campus_upload u ON u.school_id=p.school_id AND u.id=p.upload_id AND u.owner_id=p.owner_id
            WHERE p.school_id=1 AND p.state='queued' AND (p.material_code='contract')=?
              AND (? OR COALESCE(u.media_type LIKE 'image/%',FALSE)=?)
            ORDER BY p.id LIMIT 1
            """,(r,n)->new Job(r.getLong(1),r.getInt(2)+1,r.getString(3),r.getInt(4),r.getBytes(5),r.getString(6)),lane.equals("contract"),lane.equals("contract"),lane.equals("image"));
        if(jobs.isEmpty()) return;
        var job=jobs.getFirst();
        if(db.update("""
            UPDATE campus_material_preview SET state='running',attempt=attempt+1
            WHERE school_id=1 AND id=? AND state='queued' AND attempt=?
            """,job.id,job.attempt-1)!=1) return;
        String json=null,error=null;
        try {
            if(!PreflightEngine.version().equals(job.version)) throw new PreflightEngine.Failure("unavailable");
            var file=db.query("""
                SELECT u.file_name,u.payload FROM campus_material_preview p
                JOIN campus_upload u ON u.school_id=p.school_id AND u.id=p.upload_id AND u.owner_id=p.owner_id
                  AND u.content_sha256=p.content_sha256
                WHERE p.school_id=1 AND p.id=? AND NOT EXISTS
                  (SELECT 1 FROM campus_repair_file r WHERE r.school_id=p.school_id AND r.upload_id=u.id)
                """,(r,n)->new File(r.getString(1),r.getBytes(2)),job.id).stream().findFirst()
                .orElseThrow(()->new PreflightEngine.Failure("source_changed"));
            AttachmentsApi.mediaType(file.name,file.bytes);
            var result=engine.extract(job.code,file.bytes,job.hash,policies.version(job.risk));
            String actual=result.contract()!=null?"contract":job.code;
            if(!result.valid(actual,job.hash)) throw new PreflightEngine.Failure("invalid_evidence");
            json=mapper.writeValueAsString(result);
        } catch(PreflightEngine.Failure failure) { error=failure.code; }
        catch(InterruptedException interrupted) { Thread.currentThread().interrupt(); error="timeout"; }
        catch(IOException | RuntimeException failed) { error="recognition_failed"; }
        db.update("""
            UPDATE campus_material_preview SET state=?,error_code=?,result_json=?
            WHERE school_id=1 AND id=? AND attempt=? AND state='running'
            """,json==null?"failed":"ready",error,json,job.id,job.attempt);
    }
}
