package cn.campus.office.platform;

import java.io.*;
import java.nio.file.*;
import java.time.LocalDate;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import tools.jackson.databind.*;
import tools.jackson.databind.node.ObjectNode;
import static cn.campus.office.platform.JointReview.*;

/** One analysis per original. Use the voucher/contract worker's page stream whenever available. */
@Service
@Profile("local")
class JointWorker {
    private final OfficeStore store;
    private final ObjectMapper mapper;
    JointWorker(OfficeStore store,ObjectMapper mapper) { this.store=store; this.mapper=mapper; }
    static final String VERSION=version();
    private static String version() {
        var key=new ByteArrayOutputStream();
        try {
            for(String file:List.of("paddle_ocr/model_manifest.json","paddle_ocr/engine.py",LocalDocumentProcess.OCR_LOCK,
                "risk/recognize.py","risk/contract_pages.py","risk/contract_agent.py","risk/finance_fields.py",
                "risk/finance_pair.py","risk/joint_worker.py","risk/joint_fields.py"))
                key.writeBytes(OfficeStore.digest(Files.readAllBytes(Path.of("services",file))));
            return HexFormat.of().formatHex(OfficeStore.digest(key.toByteArray()));
        } catch(IOException missing) { return "unavailable"; }
    }

    void enqueue(long id) {
        store.db.update("""
            INSERT INTO campus_joint_source(school_id,revision_id,attachment_id,content_sha256,engine_version)
            SELECT school_id,revision_id,id,content_sha256,? FROM campus_attachment
              WHERE school_id=1 AND revision_id=?
            ON DUPLICATE KEY UPDATE attachment_id=campus_joint_source.attachment_id
            """,VERSION,id);
        store.db.update("""
            UPDATE campus_joint_source SET state='queued',engine_version=?,source_json=NULL,source_mode=NULL,error_code=NULL
            WHERE school_id=1 AND revision_id=? AND (state='failed' OR engine_version<>?)
            """,VERSION,id,VERSION);
    }

    static boolean valid(Source s,byte[] hash) {
        if(s==null || s.fields()==null || !HexFormat.of().formatHex(hash).equals(s.digest())
            || s.pages()<1 || s.pages()>30 || s.engine()==null || s.engine().isBlank() || s.engine().length()>180) return false;
        var f=s.fields();
        if(!KINDS.contains(f.kind()) || f.notices()==null || f.notices().size()>60
            || f.notices().stream().anyMatch(n->n==null || n.isBlank() || n.length()>1000)
            || f.amountCents()!=null && (f.amountCents()<0 || f.amountCents()>999_999_999_999L)
            || f.evidence()==null || f.evidence().size()>16) return false;
        if(f.date()!=null) {
            try { LocalDate.parse(f.date()); } catch(java.time.DateTimeException invalid) { return false; }
        }
        Set<String> keys=new HashSet<>();
        for(var e:f.evidence()) {
            if(e==null || !Set.of("kind","amountCents","date","buyer","seller").contains(e.field())
                || !new ContractReview.Evidence(e.page(),e.line(),e.text(),e.confidence(),e.box()).valid(s.pages())) return false;
            keys.add(e.field());
        }
        return (f.kind().equals("unknown") || keys.contains("kind"))
            && (f.amountCents()==null || keys.contains("amountCents")) && (f.date()==null || keys.contains("date"))
            && (f.buyer()==null || keys.contains("buyer")) && (f.seller()==null || keys.contains("seller"));
    }
    Source read(String json,byte[] hash) {
        try {
            var value=json==null?null:mapper.readValue(json,Source.class);
            return valid(value,hash)?value:null;
        } catch(RuntimeException invalid) { return null; }
    }

    // Detach the optional source even on a malformed supplement. Primary facts are independent.
    Source detach(JsonNode output,byte[] hash) {
        if(!(output instanceof ObjectNode obj) || !obj.has("joint")) return null;
        var extra=obj.get("joint");
        obj.remove("joint");
        try {
            var value=mapper.treeToValue(extra,Source.class);
            return valid(value,hash)?value:null;
        } catch(RuntimeException invalid) {
            return null;
        }
    }

    void share(Source value,long attachment,byte[] hash) {
        if(!valid(value,hash)) return;
        store.db.update("""
            UPDATE campus_joint_source SET source_json=?,state='ready',source_mode='shared',error_code=NULL
             WHERE school_id=1 AND attachment_id=? AND content_sha256=? AND state='queued' AND engine_version=?
            """,mapper.writeValueAsString(value),attachment,hash,VERSION);
    }

    private record Job(long id,int attempt,byte[] digest,String name,byte[] bytes) {}
    @Scheduled(fixedDelay=1100,initialDelay=4000)
    public void poll() {
        LocalDocumentProcess.poll(LocalDocumentProcess.Queue.JOINT,this::process);
    }
    private void process() {
        var db=store.db;
        db.update("""
            UPDATE campus_joint_source SET state='failed',error_code='timeout'
             WHERE school_id=1 AND state='running' AND updated_at<TIMESTAMPADD(SECOND,-340,CURRENT_TIMESTAMP(3))
            """);
        var jobs=db.query("""
            SELECT j.attachment_id,j.attempt,j.content_sha256,u.file_name,u.payload
              FROM campus_joint_source j
              LEFT JOIN campus_attachment a ON a.school_id=j.school_id AND a.revision_id=j.revision_id
                AND a.id=j.attachment_id AND a.content_sha256=j.content_sha256
              LEFT JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key AND u.content_sha256=a.content_sha256
              LEFT JOIN campus_finance_review f ON f.school_id=j.school_id AND f.attachment_id=j.attachment_id
              LEFT JOIN campus_contract_report c ON c.school_id=j.school_id AND c.attachment_id=j.attachment_id
              LEFT JOIN campus_risk_task t ON t.school_id=c.school_id AND t.id=c.task_id
             WHERE j.school_id=1 AND j.state='queued'
               AND COALESCE(f.state,'') NOT IN ('queued','running') AND COALESCE(t.state,'') NOT IN ('queued','running')
             ORDER BY j.attachment_id LIMIT 1
            """,(r,n)->new Job(r.getLong(1),r.getInt(2)+1,r.getBytes(3),r.getString(4),r.getBytes(5)));
        if(jobs.isEmpty()) return;
        var job=jobs.getFirst();
        if(db.update("""
            UPDATE campus_joint_source SET state='running',attempt=attempt+1,engine_version=?
             WHERE school_id=1 AND attachment_id=? AND state='queued' AND attempt=?
            """,VERSION,job.id,job.attempt-1)!=1) return;
        try {
            if(job.bytes==null || !Arrays.equals(job.digest,OfficeStore.digest(job.bytes))) {
                save(job,null,null,"source_changed"); return;
            }
            AttachmentsApi.mediaType(job.name,job.bytes);
            if(VERSION.equals("unavailable")) { save(job,null,null,"unavailable"); return; }
            var cache=db.queryForList("""
                SELECT source_json FROM campus_joint_source
                  WHERE school_id=1 AND content_sha256=? AND engine_version=? AND state='ready'
                  ORDER BY attachment_id DESC LIMIT 1
                """,String.class,job.digest,VERSION);
            var source=cache.isEmpty()?null:read(cache.getFirst(),job.digest);
            if(source!=null) { save(job,source,"cache",null); return; }
            var result=LocalDocumentProcess.run(LocalDocumentProcess.Mode.JOINT,"read",job.bytes);
            if(result.error()!=null) { save(job,null,null,result.error()); return; }
            var json=mapper.readTree(result.bytes());
            if(json.has("error")) { save(job,null,null,json.path("error").asString("recognition_failed")); return; }
            source=mapper.treeToValue(json,Source.class);
            if(valid(source,job.digest)) save(job,source,"direct",null);
            else save(job,null,null,"invalid_evidence");
        } catch(InterruptedException interrupted) {
            Thread.currentThread().interrupt(); save(job,null,null,"timeout");
        } catch(IOException | RuntimeException invalid) { save(job,null,null,"recognition_failed"); }
    }
    private void save(Job job,Source source,String mode,String error) {
        store.db.update("""
            UPDATE campus_joint_source SET state=?,source_json=?,source_mode=?,error_code=?
             WHERE school_id=1 AND attachment_id=? AND content_sha256=? AND engine_version=? AND state='running' AND attempt=?
            """,source==null?"failed":"ready",source==null?null:mapper.writeValueAsString(source),mode,
            error==null || error.matches("[a-z_]{1,48}")?error:"recognition_failed",job.id,job.digest,VERSION,job.attempt);
    }
}
