package cn.campus.office.platform;

import java.sql.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@RestController @Profile("local")
@RequestMapping("/api/v1/claim-drafts")
@Transactional(isolation=Isolation.READ_COMMITTED)
class ClaimDraftApi {
    private final OfficeStore store;
    private final ClaimSubmissions claims;
    private final ClaimAccess access;
    private final RepairOrders repairs;
    private final ObjectMapper json;
    private final MaterialPreviews previews;
    private final MaterialCatalog catalog;

    ClaimDraftApi(OfficeStore store,ClaimSubmissions claims,ClaimAccess access,RepairOrders repairs,ObjectMapper json,
                  MaterialPreviews previews,MaterialCatalog catalog) {
        this.catalog=catalog;
        this.previews=previews;
        this.store=store; this.claims=claims; this.access=access; this.repairs=repairs; this.json=json;
    }

    record Attachment(long id,String name,int size,String code) {}
    private record Draft(long id,long version,String state,Long previous,Long repair,Long revision,
                         DraftInput.Form form,String created,String updated,List<Attachment> files) {
        void current(long expected) {
            if(version!=expected) throw conflict("草稿已在另一端修改，请保留当前内容并重新读取云端版本");
        }
        void active() {
            if(!"active".equals(state)) throw conflict("草稿已提交或删除，请刷新草稿箱并查看我的申请");
        }
        Map<String,Object> view() {
            active();
            var data=form.fields(previous,repair);
            data.put("id",id);
            data.put("version",version);
            data.put("createdAt",created);
            data.put("updatedAt",updated);
            data.put("attachments",files);
            return data;
        }
        Map<String,Object> submission(String key) {
            if(form.ruleVersion()==null) throw invalid("请先完成材料预检并保存草稿");
            var body=form.fields(previous,repair);
            body.put("attachmentIds",files.stream().map(Attachment::id).toList());
            body.put("materialCodes",files.stream().map(Attachment::code).toList());
            body.put("requestId",key);
            return body;
        }
    }

    private Draft row(ResultSet r) throws SQLException {
        var content=r.getString("form_json");
        return new Draft(r.getLong("id"),r.getLong("version_no"),r.getString("state"),
            r.getObject("previous_id",Long.class),r.getObject("repair_id",Long.class),r.getObject("revision_id",Long.class),
            content==null?null:json.readValue(content,DraftInput.Form.class),
            r.getTimestamp("created_at").toInstant().toString(),r.getTimestamp("updated_at").toInstant().toString(),
            new ArrayList<>());
    }

    private List<Draft> load(long user,Long id) {
        var results=new LinkedHashMap<Long,Draft>();
        store.db.query("""
            SELECT d.*,f.upload_id,f.material_code,u.file_name,u.file_size
            FROM campus_claim_draft d
            LEFT JOIN campus_claim_draft_file f ON f.draft_id=d.id
            LEFT JOIN campus_upload u ON u.id=f.upload_id AND u.school_id=d.school_id AND u.owner_id=d.owner_id
            WHERE d.school_id=1 AND d.owner_id=? AND
            """+(id==null?" d.state='active'":" d.id=?")+
            " ORDER BY d.updated_at DESC,d.id DESC,f.position_no",r->{
                long key=r.getLong("id");
                var item=results.get(key);
                if(item==null) { item=row(r); results.put(key,item); }
                if(r.getObject("upload_id")!=null) {
                    if(r.getString("file_name")==null) throw conflict("草稿材料已不可用，请刷新后核对");
                    item.files.add(new Attachment(r.getLong("upload_id"),r.getString("file_name"),
                        r.getInt("file_size"),r.getString("material_code")));
                }
            },id==null?new Object[]{user}:new Object[]{user,id});
        return List.copyOf(results.values());
    }

    private Draft own(long user,long id) {
        return load(user,id).stream().findFirst().orElseThrow(OfficeError::forbidden);
    }

    // Share the direct-submission lock. This covers two devices creating the first
    // supplement concurrently as well as submit/update/discard races.
    private Account writer(Ticket ticket) {
        var actor=store.writing(ticket.token(),false);
        if(!actor.has("teacher") || actor.has("administrator") || actor.has("super_admin") || actor.repairWorker())
            throw forbidden();
        store.db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,actor.id());
        return actor;
    }

    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Object list(@AuthenticationPrincipal Ticket ticket) {
        return load(ticket.user().id(),null).stream().map(Draft::view).toList();
    }

    @GetMapping("/{id}") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Object detail(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        return own(ticket.user().id(),id).view();
    }

    private void source(Account actor,DraftInput input,long id) {
        Long previous=input.previousId(), repair=input.repairId();
        if(previous!=null) {
            var prior=access.get(actor,previous);
            if(prior.submitterId()!=actor.id()) throw forbidden();
            if(!prior.canResubmit()) throw conflict("仅最新退回版本可补件");
            if(!Objects.equals(repair,prior.repair()==null?null:prior.repair().id()))
                throw conflict("请保留退回单的来源工单");
            if(repair!=null) checkRepair(input,prior.repair().amountCents());
        } else if(repair!=null) checkRepair(input,repairs.draft(actor,repair).amountCents());
        claims.checkSource(actor.id(),previous,repair,id);
    }

    private void checkRepair(DraftInput input,long cents) {
        if(!"repair".equals(input.form().category()) || input.form().amountCents()!=cents)
            throw conflict("维修报账的类别和金额应与原工单一致");
    }

    private record Receipt(long draft,long version,byte[] hash) {}

    @PostMapping
    public Object create(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        return save(writer(ticket),null,DraftInput.parse(body,false));
    }

    @PostMapping("/{id}")
    public Object update(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        return save(writer(ticket),id,DraftInput.parse(body,true));
    }

    private Object save(Account actor,Long target,DraftInput input) {
        long user=actor.id();
        var db=store.db;
        var digest=OfficeStore.digest(json.writeValueAsBytes(List.of(target==null?0L:target,input)));
        var receipts=db.query("""
            SELECT draft_id,version_no,request_hash FROM campus_claim_draft_request
            WHERE school_id=1 AND owner_id=? AND request_id=?
            """,(r,n)->new Receipt(r.getLong(1),r.getLong(2),r.getBytes(3)),user,input.requestId());
        if(!receipts.isEmpty()) {
            var last=receipts.getFirst();
            if(!Arrays.equals(last.hash,digest)) throw conflict("同一保存请求不能用于不同内容");
            var draft=own(user,last.draft);
            draft.current(last.version);
            return draft.view();
        }
        if(target!=null) {
            var prior=own(user,target);
            prior.active();
            prior.current(input.version());
            if(!Objects.equals(prior.previous,input.previousId()) || !Objects.equals(prior.repair,input.repairId()))
                throw conflict("编辑时不能更改来源单据");
        }
        long id=target==null?0:target;
        source(actor,input,id);
        claims.files(actor,input.attachmentIds(),input.previousId(),id);
        String data=json.writeValueAsString(input.form());
        if(target==null) {
            db.update("""
                INSERT INTO campus_claim_draft(school_id,owner_id,previous_id,repair_id,form_json)
                VALUES(1,?,?,?,?)
                """,user,input.previousId(),input.repairId(),data);
            id=store.insertedId();
        } else {
            if(db.update("""
                UPDATE campus_claim_draft SET form_json=?,version_no=version_no+1,updated_at=UTC_TIMESTAMP(3)
                WHERE school_id=1 AND owner_id=? AND id=? AND state='active' AND version_no=?
                """,data,user,id,input.version())!=1) throw conflict("草稿已更新，请重新读取");
            db.update("DELETE FROM campus_claim_draft_file WHERE draft_id=?",id);
        }
        for(int i=0;i<input.attachmentIds().size();i++)
            db.update("""
                INSERT INTO campus_claim_draft_file(draft_id,position_no,upload_id,material_code) VALUES(?,?,?,?)
                """,id,i+1,input.attachmentIds().get(i),input.materialCodes().get(i));
        db.update("""
            INSERT INTO campus_claim_draft_request(school_id,owner_id,request_id,request_hash,draft_id,version_no)
            VALUES(1,?,?,?,?,?)
            """,user,input.requestId(),digest,id,input.version()+1);
        previews.prepare(actor,input);
        store.audit(user,target==null?"claim_draft_create":"claim_draft_save",id);
        return own(user,id).view();
    }

    private void close(long user,long id,Long revision) {
        store.db.update("DELETE FROM campus_claim_draft_file WHERE draft_id=?",id);
        store.db.update("""
            UPDATE campus_claim_draft SET form_json=NULL,previous_id=NULL,repair_id=NULL,
              state=?,revision_id=?,updated_at=UTC_TIMESTAMP(3)
            WHERE school_id=1 AND owner_id=? AND id=?
            """,revision==null?"discarded":"submitted",revision,user,id);
        store.audit(user,revision==null?"claim_draft_discard":"claim_draft_submit",id);
    }

    @PostMapping("/{id}/submit")
    public Object submit(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        var actor=writer(ticket);
        var draft=own(actor.id(),id);
        draft.current(new Fields(body).only("version").id("version"));
        if(draft.revision!=null) return access.get(actor,draft.revision);
        draft.active();
        var claim=claims.post(actor,draft.submission(store.randomString(24)),id);
        close(actor.id(),id,claim.id());
        return claim;
    }

    @PostMapping("/{id}/policy-reminder")
    public Object remind(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        var actor=writer(ticket);
        var draft=own(actor.id(),id);
        draft.active();
        draft.current(new Fields(body).only("version").id("version"));
        return catalog.remind(actor.id(),draft.form);
    }

    @PostMapping("/{id}/discard")
    public Object discard(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        var actor=writer(ticket);
        var draft=own(actor.id(),id);
        draft.current(new Fields(body).only("version").id("version"));
        if(!"discarded".equals(draft.state)) {
            draft.active();
            close(actor.id(),id,null);
        }
        return Map.of("ok",true);
    }
}
