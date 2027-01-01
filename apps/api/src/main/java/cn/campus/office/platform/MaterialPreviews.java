package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.PreflightEngine.Extraction;
import static cn.campus.office.platform.FinanceReview.*;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class MaterialPreviews {
    private final OfficeStore store;
    private final ObjectMapper json;
    private final MaterialCatalog catalog;
    private final RiskPolicies policies;
    private final PreflightEngine engine;
    MaterialPreviews(OfficeStore store,ObjectMapper json,MaterialCatalog catalog,RiskPolicies policies,PreflightEngine engine) {
        this.store=store; this.json=json; this.catalog=catalog; this.policies=policies; this.engine=engine;
    }

    record Context(long ruleId,int ruleVersion,RiskPolicies.Policy risk) {}
    Context current() {
        var edition=catalog.current();
        return new Context(edition.id(),edition.policy().version(),policies.current());
    }
    record Upload(long id,String name,byte[] hash) {}
    record Task(long id,Upload file,String code,String state,String error,long version,Extraction raw,Facts corrected) {
        Facts facts() { return corrected!=null?corrected:raw==null?null:raw.voucher(); }
        String displayState() { return publicState(state); }
    }
    private static String publicState(String state) { return state.equals("queued")?"running":state; }
    record Status(long taskId,String state,long version) {}
    record Probe(long id,String state,long version,boolean current) {}
    record Snapshot(long id,String name,String code,boolean reused,List<Edit> history) {}
    static String normalized(String value) { return value.isEmpty()?"voucher":value; }
    private static final Set<String> TYPES=Set.of("invoice","receipt","voucher","contract");

    // Old rejected originals may be retained for a supplement. Never treat a dispatched
    // repair photo or a submitted/archived claim as an editable private upload.
    private static final String AVAILABLE="""
        AND NOT EXISTS (SELECT 1 FROM campus_leave_file l WHERE l.school_id=u.school_id AND l.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_travel_money m WHERE m.school_id=u.school_id AND m.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_purchase_paper l WHERE l.school_id=u.school_id AND l.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_office_file l WHERE l.school_id=u.school_id AND l.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_repair_file r WHERE r.school_id=u.school_id AND r.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_food_file f WHERE f.school_id=u.school_id AND f.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_meal_file m WHERE m.school_id=u.school_id AND m.upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM campus_attachment a JOIN campus_claim_revision c
          ON c.school_id=a.school_id AND c.id=a.revision_id
          WHERE a.school_id=u.school_id AND a.object_key=u.object_key AND c.state<>'rejected')
        """;
    // Poll all private uploads in one snapshot. No user/queue locks, document bytes,
    // extracted fields, policy JSON, corrections, or enqueue writes on this path.
    List<Probe> probes(long owner,List<Long> ids) {
        var params=new ArrayList<Object>();
        params.add(PreflightEngine.version());
        params.add(owner);
        params.addAll(ids);
        String slots=String.join(",",Collections.nCopies(ids.size(),"?"));
        return store.db.query("""
            SELECT p.id,p.state,p.edit_version,
                (p.engine_version=? AND p.rule_version_id=(
                  SELECT id FROM campus_rule_version WHERE school_id=1 ORDER BY version_no DESC LIMIT 1)
                 AND p.risk_version=(SELECT MAX(version_no) FROM campus_risk_policy WHERE school_id=1))
            FROM campus_material_preview p JOIN campus_upload u
              ON u.school_id=p.school_id AND u.id=p.upload_id AND u.owner_id=p.owner_id AND u.content_sha256=p.content_sha256
            WHERE p.school_id=1 AND p.owner_id=? AND p.id IN (
            """+slots+") "+AVAILABLE,
            (r,n)->new Probe(r.getLong(1),r.getString(2),r.getLong(3),r.getBoolean(4)),params.toArray());
    }
    List<Status> status(long owner,List<Long> ids) {
        var indexed=new HashMap<Long,Probe>();
        for(var row:probes(owner,ids)) indexed.put(row.id,row);
        // A stale task must not disclose another task's existence through a partial reply.
        if(!indexed.keySet().containsAll(ids)) throw forbidden();
        if(indexed.values().stream().anyMatch(row->!row.current)) throw conflict("识别规则已更新，请重新预审");
        return ids.stream().map(indexed::get)
            .map(row->new Status(row.id,publicState(row.state),row.version)).toList();
    }
    private Upload file(long owner,long upload) {
        return store.db.query("""
            SELECT u.id,u.file_name,u.content_sha256 FROM campus_upload u
            WHERE u.school_id=1 AND u.owner_id=? AND u.id=?
            """+AVAILABLE,(r,n)->new Upload(r.getLong(1),r.getString(2),r.getBytes(3)),owner,upload)
            .stream().findFirst().orElseThrow(OfficeError::forbidden);
    }

    // Key scope follows Nexus Command artifact_stage_cache and Kuaiji intelligence/cache:
    // actor + original + declared type + versions. Never key on the filename or claim amount.
    private long enqueue(long user,Upload file,String code,Context context) {
        if(!TYPES.contains(code)) return 0;
        store.db.update("""
            INSERT INTO campus_material_preview
              (school_id,owner_id,upload_id,content_sha256,material_code,rule_version_id,risk_version,engine_version)
            VALUES(1,?,?,?,?,?,?,?)
            ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)
            """,user,file.id,file.hash,code,context.ruleId,context.risk.version(),PreflightEngine.version());
        return store.insertedId();
    }
    void prepare(Account owner,DraftInput draft) {
        if(draft.attachmentIds().isEmpty()) return;
        var context=current();
        for(int i=0;i<draft.attachmentIds().size();i++) {
            var upload=file(owner.id(),draft.attachmentIds().get(i));
            enqueue(owner.id(),upload,normalized(draft.materialCodes().get(i)),context);
        }
    }

    private Task load(long owner,long id,Context context) {
        return store.db.query("""
            SELECT u.id,u.file_name,u.content_sha256,p.material_code,p.state,p.error_code,p.edit_version,
                   p.result_json,p.effective_json,p.rule_version_id,p.risk_version,p.engine_version
            FROM campus_material_preview p JOIN campus_upload u
              ON u.school_id=p.school_id AND u.id=p.upload_id AND u.owner_id=p.owner_id AND u.content_sha256=p.content_sha256
            WHERE p.school_id=1 AND p.owner_id=? AND p.id=?
            """+AVAILABLE,(r,n)->{
                if(context.ruleId!=r.getLong(10) || context.risk.version()!=r.getInt(11)
                    || !PreflightEngine.version().equals(r.getString(12))) throw conflict("识别规则已更新，请重新预审");
                var upload=new Upload(r.getLong(1),r.getString(2),r.getBytes(3));
                return new Task(id,upload,r.getString(4),r.getString(5),r.getString(6),r.getLong(7),
                    r.getString(8)==null?null:json.readValue(r.getString(8),Extraction.class),
                    r.getString(9)==null?null:json.readValue(r.getString(9),Facts.class));
            },owner,id).stream().findFirst().orElseThrow(OfficeError::forbidden);
    }
    Task start(Account actor,long upload,String declared,Context context,Long retry) {
        var file=file(actor.id(),upload);
        long id=enqueue(actor.id(),file,normalized(declared),context);
        if(id==0) return new Task(0,file,declared,"skipped",null,0,null,null);
        if(retry!=null && retry==id) {
            if(store.db.update("""
                UPDATE campus_material_preview SET state='queued',error_code=NULL
                WHERE school_id=1 AND owner_id=? AND id=? AND state='failed'
                """,actor.id(),id)!=1) throw conflict("预审状态已更新，请刷新");
            store.audit(actor.id(),"preview_retry",id);
        }
        return load(actor.id(),id,context);
    }

    List<Edit> history(long task,long upload,long version) {
        if(version==0) return List.of();
        return store.db.query("""
            SELECT version_no,actor_name,created_at,reason,changes_json FROM campus_material_preview_edit
            WHERE school_id=1 AND task_id=? AND version_no<=? ORDER BY version_no DESC
            """,(r,n)->new Edit(r.getLong(1),upload,r.getString(2),r.getTimestamp(3).toInstant().toString(),r.getString(4),
                json.readValue(r.getString(5),new TypeReference<List<Delta>>(){})),task,version);
    }
    void correct(Account actor,long id,Map<String,Object> body) {
        var f=new Fields(body).only("version","reason","changes");
        long version=Budgets.number(f,"version",0,Integer.MAX_VALUE-1);
        String reason=f.text("reason",500);
        var task=load(actor.id(),id,current());
        if(!task.state.equals("ready") || version!=task.version) throw conflict("预审内容已更新，请刷新后再修正");
        if(!(body.get("changes") instanceof List<?> changes)) throw invalid("请核对修正内容");
        List<Delta> deltas=List.of();
        String effective=null;
        if(!changes.isEmpty()) {
            var input=VoucherChanges.parse(Map.of("baseVersion",version,"sourceToken","preview",
                "attachmentId",task.file.id,"reason",reason,"changes",changes),true);
            var applied=VoucherChanges.apply(task.facts(),input.changes());
            effective=json.writeValueAsString(applied.facts());
            deltas=applied.changes();
        }
        if(store.db.update("""
            UPDATE campus_material_preview SET effective_json=COALESCE(?,effective_json),edit_version=edit_version+1
            WHERE school_id=1 AND id=? AND owner_id=? AND edit_version=? AND state='ready'
            """,effective,id,actor.id(),version)!=1) throw conflict("预审内容已更新，请刷新后再修正");
        store.db.update("""
            INSERT INTO campus_material_preview_edit(school_id,task_id,version_no,actor_name,reason,changes_json)
            VALUES(1,?,?,?,?,?)
            """,id,version+1,actor.name(),reason,json.writeValueAsString(deltas));
        store.audit(actor.id(),"material_preview_edit",id);
    }

    byte[] page(Account actor,long id,int page) {
        var task=load(actor.id(),id,current());
        if(task.raw==null || page<1 || page>task.raw.pages()) throw invalid("当前材料或页码不可预览");
        byte[] bytes=store.db.queryForObject("""
            SELECT payload FROM campus_upload WHERE school_id=1 AND owner_id=? AND id=?
            """,byte[].class,actor.id(),task.file.id);
        if(!Arrays.equals(OfficeStore.digest(bytes),task.file.hash)) throw conflict("原件校验失败，请重新上传");
        return LocalDocumentProcess.page(bytes,page);
    }

    // All three regular workers have been queued but cannot see the uncommitted revision.
    // Copy only validated raw facts. Never promote an applicant's values or a reviewed decision.
    void link(Account actor,long revision,boolean acceptsContracts) {
        record Match(long attachment,long task,long version,String code,byte[] digest,String raw) {}
        var matches=store.db.query("""
            SELECT a.id,p.id,p.edit_version,a.material_code,a.content_sha256,p.result_json
            FROM campus_attachment a JOIN campus_claim_revision c ON c.school_id=a.school_id AND c.id=a.revision_id
            JOIN campus_claim_risk_policy cp ON cp.school_id=c.school_id AND cp.revision_id=c.id
            JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key AND u.content_sha256=a.content_sha256
            JOIN campus_material_preview p ON p.school_id=u.school_id AND p.upload_id=u.id AND p.owner_id=u.owner_id
              AND p.content_sha256=a.content_sha256 AND p.material_code=a.material_code AND p.rule_version_id=c.rule_version_id
              AND p.risk_version=cp.version_no AND p.engine_version=?
            WHERE a.school_id=1 AND a.revision_id=? AND c.submitter_id=? AND u.owner_id=c.submitter_id
            """,(r,n)->new Match(r.getLong(1),r.getLong(2),r.getLong(3),r.getString(4),r.getBytes(5),r.getString(6)),
            PreflightEngine.version(),revision,actor.id());
        for(var m:matches) {
            var raw=m.raw==null?null:json.readValue(m.raw,Extraction.class);
            if(acceptsContracts && raw!=null && raw.contract()!=null && !m.code.equals("contract"))
                throw conflict("发现未分类的合同，请将材料类型改为合同后再提交");
            boolean reused=engine.promote(revision,m.attachment,m.digest,m.code,raw);
            store.db.update("""
                INSERT INTO campus_material_preview_link(school_id,revision_id,attachment_id,task_id,edit_version,reused)
                VALUES(1,?,?,?,?,?)
                """,revision,m.attachment,m.task,m.version,reused);
            if(reused) store.audit(actor.id(),"material_preview_reused",m.attachment);
        }
    }
    List<Snapshot> snapshots(long revision) {
        record Link(long task,long upload,String name,String code,long version,boolean reused) {}
        var links=store.db.query("""
            SELECT l.task_id,u.id,u.file_name,a.material_code,l.edit_version,l.reused
            FROM campus_material_preview_link l JOIN campus_attachment a
              ON a.school_id=l.school_id AND a.id=l.attachment_id AND a.revision_id=l.revision_id
            JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key
            WHERE l.school_id=1 AND l.revision_id=? ORDER BY a.id
            """,(r,n)->new Link(r.getLong(1),r.getLong(2),r.getString(3),r.getString(4),r.getLong(5),r.getBoolean(6)),revision);
        return links.stream().map(l->new Snapshot(l.upload,l.name,l.code,l.reused,history(l.task,l.upload,l.version))).toList();
    }
}
