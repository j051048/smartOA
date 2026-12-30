package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.ClaimsApi.Submission;
import cn.campus.office.platform.ClaimsApi.LabeledSubmission;
import static cn.campus.office.platform.OfficeError.*;

/** One posting path for cloud drafts, direct claims and returned revisions. */
@Service @Profile("local")
@Transactional(propagation=Propagation.MANDATORY)
class ClaimSubmissions {
    private final OfficeStore store;
    private final ClaimAccess access;
    private final MaterialCatalog catalog;
    private final NoticeService notices;
    private final FinanceWorker finance;
    private final ContractWorker contracts;
    private final JointWorker joint;
    private final RiskPolicies risk;
    private final BudgetService budgets;
    private final RepairOrders repairs;
    private final FlowRules routing;
    private final MaterialPreviews previews;
    private final ObjectMapper mapper;
    ClaimSubmissions(OfficeStore store,ClaimAccess access,MaterialCatalog catalog,ObjectMapper mapper,NoticeService notices,
              FinanceWorker finance,ContractWorker contracts,RiskPolicies risk,JointWorker joint,BudgetService budgets,RepairOrders repairs,
              FlowRules routing,MaterialPreviews previews) {
        this.previews=previews;
        this.routing=routing;
        this.repairs=repairs;
        this.budgets=budgets;
        this.joint=joint;
        this.contracts=contracts; this.risk=risk;
        this.store=store; this.access=access; this.catalog=catalog; this.mapper=mapper; this.notices=notices; this.finance=finance;
    }

    private record Existing(long revision,byte[] hash) {}
    private record Proof(long id,String key,byte[] hash) {}
    List<Proof> files(Account actor,List<Long> ids,Long previous,long draftId) {
        return files(actor,ids,previous,draftId,null);
    }
    interface Source {
        default Set<Long> sources(){return Set.of();}
        default Set<Long> shareable(){return Set.of();}
        boolean replaces(OfficeStore store,ClaimAccess.Claim old);
        void bind(OfficeStore store,BudgetService budgets,Account actor,long id,long cents);
    }
    private List<Proof> files(Account actor,List<Long> ids,Long previous,long draftId,Source transfer) {
        var proofs=new ArrayList<Proof>();
        var hashes=new HashSet<String>();
        for(long file:ids) {
            var proof=store.db.query("""
                SELECT id,object_key,content_sha256 FROM campus_upload WHERE school_id=1 AND id=? AND owner_id=? FOR UPDATE
                """,(r,n)->new Proof(r.getLong(1),r.getString(2),r.getBytes(3)),file,actor.id())
                .stream().findFirst().orElseThrow(OfficeError::forbidden);
            if(!hashes.add(HexFormat.of().formatHex(proof.hash))) throw invalid("请勿重复上传内容相同的材料");
            SitePhotos.ensureNotFood(store,file);
            if(store.count("SELECT COUNT(*) FROM campus_travel_money WHERE school_id=1 AND active_hash=?",proof.hash)>0)
                throw conflict("银行收付回单不能作为报账原件");
            if(store.count("""
                SELECT COUNT(*) FROM campus_attachment a
                JOIN campus_claim_revision c ON c.school_id=a.school_id AND c.id=a.revision_id
                LEFT JOIN campus_travel_claim t ON t.school_id=c.school_id AND t.revision_id=c.id
                WHERE a.school_id=1 AND a.content_sha256=? AND c.state IN ('in_review','approved')
                  AND (t.travel_id IS NOT NULL OR ?) AND a.material_code IN ('invoice','voucher')
                """,proof.hash,transfer instanceof TravelService.Transfer)>0)
                throw conflict("该票据已在其他报账单中使用，不能重复报销差旅费用");
            boolean source=transfer!=null && transfer.sources().contains(file);
            if(!source && (store.count("SELECT COUNT(*) FROM campus_purchase_event WHERE school_id=1 AND upload_id=?",file)>0 ||
                store.count("SELECT COUNT(*) FROM campus_purchase_paper WHERE school_id=1 AND active_hash=?",proof.hash)>0 ||
                store.count("SELECT COUNT(*) FROM campus_purchase_batch WHERE school_id=1 AND active_receipt=?",proof.hash)>0))
                throw conflict("凭证已登记采购，请从采购单对账并转报账");
            if(store.count("SELECT COUNT(*) FROM campus_repair_file WHERE school_id=1 AND upload_id=?",file)>0)
                throw conflict("工单照片已随来源单附上，请另行提供报账材料");
            var bound=store.db.queryForList("SELECT revision_id FROM campus_attachment WHERE school_id=1 AND object_key=?",
                Long.class,proof.key);
            if(!bound.isEmpty() && (previous==null || !bound.contains(previous)) &&
                !(source && transfer.shareable().contains(file)))
                throw conflict("附件已用于其他报账，请重新选择凭证");
            if(store.count("SELECT COUNT(*) FROM campus_claim_draft_file WHERE upload_id=? AND draft_id<>?",file,draftId)>0)
                throw conflict("材料已在另一份草稿中，请从草稿箱继续填报");
            proofs.add(proof);
        }
        return proofs;
    }
    void lockRevision(long id) {
        if(store.db.queryForList("SELECT id FROM campus_claim_revision WHERE school_id=1 AND id=? FOR UPDATE",
            Long.class,id).isEmpty()) throw forbidden();
    }

    void checkSource(long user,Long previous,Long repairId,long draftId) {
        if((previous!=null || repairId!=null) && store.count("""
            SELECT COUNT(*) FROM campus_claim_draft WHERE school_id=1 AND owner_id=?
              AND id<>? AND (previous_id=? OR repair_id=?)
            """,user,draftId,previous,repairId)>0)
            throw conflict("已有同一来源的云草稿，请刷新草稿箱后继续");
    }

    ClaimAccess.Claim post(Account actor,Map<String,Object> body,long draftId) {
        return post(actor,body,draftId,null);
    }
    ClaimAccess.Claim post(Account actor,Map<String,Object> body,long draftId,Source transfer) {
        if(!actor.has("teacher")) throw forbidden();
        Submission request=Submission.parse(body);
        var labeled=LabeledSubmission.parse(request,body);
        // Preserve the original hash for retries from clients predating material labels.
        var choice=Budgets.Choice.parse(body);
        Object payload=body.containsKey("ruleVersion")?labeled:request;
        String response=Resubmissions.note(body);
        if(!response.isEmpty()) payload=List.of(payload,response);
        Long repairId=body.containsKey("repairId")?new Fields(body).id("repairId"):null;
        if(repairId!=null) payload=List.of(payload,repairId);
        var hash=OfficeStore.digest(mapper.writeValueAsBytes(choice==null?payload:List.of(payload,choice)));
        var db=store.db;
        // Serialize a user's double-clicks even if the retry arrives before the first insert.
        db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,actor.id());
        var found=db.query("""
            SELECT revision_id,request_hash FROM campus_submission WHERE school_id=1 AND owner_id=? AND request_id=?
            """,(rs,n)->new Existing(rs.getLong(1),rs.getBytes(2)),actor.id(),request.requestId());
        if(!found.isEmpty()) {
            var prior=found.getFirst();
            if(!Arrays.equals(prior.hash,hash)) throw conflict("同一请求号不能用于不同内容");
            return access.get(actor,prior.revision);
        }
        var active=catalog.current();
        if(labeled.ruleVersion()!=active.policy().version()) throw conflict("材料规则已更新，请重新预检后提交");
        active.checkSubmission(labeled.ruleVersion(),request.category(),request.cents());
        active.match(request.category(),request.cents()).check(labeled.materialCodes());
        String no="BX-"+UUID.randomUUID().toString().substring(0,13).replace("-","").toUpperCase(Locale.ROOT);
        int revision=1;
        if(request.previous()!=null) {
            lockRevision(request.previous());
            var prior=access.get(actor,request.previous());
            if(prior.submitterId()!=actor.id()) throw forbidden();
            if(transfer==null ? !prior.canResubmit() : !transfer.replaces(store,prior))
                throw conflict("仅最新退回版本可补件重提，采购或差旅单请从原业务页面重提");
            if(response.isEmpty() && catalog.formal(labeled.ruleVersion()))
                throw invalid("正式制度下补件重提必须填写补正说明");
            if(!Objects.equals(repairId,prior.repair()==null?null:prior.repair().id()))
                throw conflict("退回重提不能变更或移除来源工单");
            no=prior.claimNo();
            revision=prior.revision()+1;
        }
        if(repairId!=null) repairs.attach(actor,repairId,request.category(),request.cents(),no,request.previous()!=null);
        checkSource(actor.id(),request.previous(),repairId,draftId);
        var proofs=files(actor,request.files(),request.previous(),draftId,transfer);
        var route=routing.resolve(actor,request.category(),request.cents());
        db.update("""
            INSERT INTO campus_claim_revision(school_id,claim_no,revision_no,submitter_id,unit_id,rule_version_id,
                category,amount_cents,state,current_stage) VALUES(1,?,?,?,?,?,?,?,'in_review',1)
            """,no,revision,actor.id(),actor.unitId(),active.id(),request.category(),request.cents());
        long id=store.insertedId();
        if(transfer==null) budgets.hold(actor,id,request.cents(),choice);
        else transfer.bind(store,budgets,actor,id,request.cents());
        risk.bind(id);
        db.update("""
            INSERT INTO campus_submission(school_id,revision_id,previous_id,owner_id,request_id,request_hash,
                submitter_name,unit_name,title,description) VALUES(1,?,?,?,?,?,?,?,?,?)
            """,id,request.previous(),actor.id(),request.requestId(),hash,actor.name(),actor.unitName(),request.title(),request.description());
        if(!response.isEmpty()) db.update("""
            INSERT INTO campus_resubmission_note(school_id,revision_id,note) VALUES(1,?,?)
            """,id,response);
        for(int i=0;i<proofs.size();i++) {
            var proof=proofs.get(i);
            db.update("""
                INSERT INTO campus_attachment(school_id,revision_id,material_code,object_key,content_sha256)
                VALUES(1,?,?,?,?)
                """,id,labeled.materialCodes().get(i),proof.key,proof.hash);
        }
        routing.freeze(id,route);
        store.audit(actor.id(),revision==1?"submit":"resubmit",id);
        notices.pending(id,1);
        finance.enqueue(id);
        if(labeled.materialCodes().contains("contract")) contracts.enqueue(id);
        joint.enqueue(id);
        previews.link(actor,id,active.match(request.category(),request.cents()).requirements().stream()
            .anyMatch(rule->rule.code().equals("contract")));
        return access.get(actor,id);
    }
}
