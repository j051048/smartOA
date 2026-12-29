package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.reimbursement.ApprovalRound;
import static cn.campus.office.platform.OfficeError.*;

@RestController
@Profile("local")
@RequestMapping("/api/v1/claims")
class ClaimsApi {
    private final OfficeStore store;
    private final ClaimAccess access;
    private final NoticeService notices;
    private final PurchaseSettlement purchases;
    private final ClaimSubmissions submissions;
    private final FinanceClearance clearance;
    ClaimsApi(OfficeStore store,ClaimAccess access,NoticeService notices,PurchaseSettlement purchases,ClaimSubmissions submissions,FinanceClearance clearance) {
        this.clearance=clearance;
        this.store=store; this.access=access; this.notices=notices;
        this.purchases=purchases; this.submissions=submissions;
    }

    @GetMapping @Transactional(readOnly=true)
    public Object list(@AuthenticationPrincipal Ticket ticket,@RequestParam String scope) {
        var actor=ticket.user();
        if(actor.has("administrator") || actor.has("super_admin") ||
            ("mine".equals(scope) && !actor.has("teacher")) ||
            (Set.of("pending","processed").contains(scope) && Collections.disjoint(actor.roles(),OfficeStore.STEPS)))
            throw forbidden();
        if("detail".equals(scope)) throw invalid("请选择有效的单据范围");
        return access.list(ticket.user(),scope,null);
    }
    @GetMapping("/{id}") @Transactional(readOnly=true)
    public Object detail(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        return access.get(ticket.user(),id);
    }

    @GetMapping("/{id}/resubmissions") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Object resubmissions(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        var actor=ticket.user();
        var claim=access.get(actor,id);
        return Map.of("items",access.resubmissions(actor,claim));
    }

    record Submission(String requestId,String category,long cents,String title,String description,List<Long> files,Long previous) {
        static Submission parse(Map<String,Object> body) {
            var f=new Fields(body).only("category","amountCents","title","description","requestId","attachmentIds","previousId",
                "ruleVersion","materialCodes","budgetYear","budgetVersion","projectCode","repairId","resubmissionNote");
            String key=f.text("requestId",64);
            if(!key.matches("[a-zA-Z0-9_-]{12,64}")) throw invalid("请核对提交请求号");
            var files=f.list("attachmentIds",8).stream().map(Fields::positive).toList();
            if(new HashSet<>(files).size()!=files.size()) throw invalid("请勿重复添加同一份附件");
            return new Submission(key,f.text("category",32),f.id("amountCents"),f.text("title",100),f.text("description",1000),
                files,body.containsKey("previousId") ? f.id("previousId") : null);
        }
    }
    record LabeledSubmission(Submission submission,long ruleVersion,List<String> materialCodes) {
        static LabeledSubmission parse(Submission submission,Map<String,Object> body) {
            if(!body.containsKey("ruleVersion") && !body.containsKey("materialCodes"))
                return new LabeledSubmission(submission,1,Collections.nCopies(submission.files.size(),"voucher"));
            var fields=new Fields(body);
            var codes=fields.list("materialCodes",8).stream().map(raw->{
                if(!(raw instanceof String code) || !code.matches("[a-z][a-z0-9_]{1,31}")) throw invalid("请为每份附件选择材料类型");
                return code;
            }).toList();
            if(codes.size()!=submission.files.size()) throw invalid("附件与材料类型须一一对应");
            return new LabeledSubmission(submission,fields.id("ruleVersion"),codes);
        }
    }
    @PostMapping @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object submit(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        return submissions.post(store.writing(ticket.token(),false),body,0);
    }

    @PostMapping("/{id}/decisions") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object decide(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> data) {
        var actor=store.writing(ticket.token(),false);
        var f=new Fields(data).only("stage","decision","opinion");
        var stage=f.id("stage");
        var decision=f.text("decision",16);
        if(stage>4 || !Set.of("approved","rejected").contains(decision)) throw invalid("审批决定或节点无效");
        boolean accept=decision.equals("approved");
        var opinion=f.text("opinion",500,false);
        if(!accept && opinion.isBlank()) throw invalid("退回时请填写具体原因");
        submissions.lockRevision(id);
        var claim=access.get(actor,id);
        if(!claim.state().equals("in_review") || stage!=claim.stage()) throw conflict("单据状态已变化，请刷新待办");
        if(!claim.canDecide()) throw forbidden();
        if(accept && stage==2 && store.count("""
            SELECT COUNT(*) FROM campus_attachment a
            LEFT JOIN campus_contract_report r ON r.school_id=a.school_id AND r.revision_id=a.revision_id
                AND r.attachment_id=a.id AND r.source_sha256=a.content_sha256
            LEFT JOIN campus_contract_disposition d ON d.school_id=r.school_id AND d.task_id=r.task_id
            WHERE a.school_id=1 AND a.revision_id=? AND a.material_code='contract' AND d.task_id IS NULL
            """,id)>0) throw conflict("请先完成各份合同的财务复核。识别不可用时可按原件人工复核，或退回补件。");
        if(accept && stage>=2) clearance.approve(claim,actor);
        var step=ApprovalRound.Stage.values()[claim.stage()-1];
        var next=new ApprovalRound(step).decide(step,accept);
        var db=store.db;
        ApprovalRouting.confirmActor(store,actor,claim);
        db.update("""
            INSERT INTO campus_approval_record(school_id,revision_id,stage,actor_id,decision,opinion)
                VALUES(1,?,?,?,?,?)
            """,id,stage,actor.id(),decision,opinion);
        boolean archive=next.stage()==ApprovalRound.Stage.APPROVED;
        var state=archive?"approved":accept?"in_review":"rejected";
        if(db.update("""
            UPDATE campus_claim_revision SET state=?,current_stage=?,lock_version=lock_version+1
            WHERE school_id=1 AND id=? AND state='in_review' AND current_stage=?
            """,state,archive || !accept?stage:stage+1,id,stage)!=1) throw conflict("请勿重复审批");
        store.audit(actor.id(),decision,id);
        if(archive) {
            if(store.count("""
                SELECT COUNT(*) FROM campus_approval_record p
                JOIN campus_assignment a ON a.school_id=p.school_id AND a.revision_id=p.revision_id
                  AND a.stage=p.stage AND a.user_id=p.actor_id
                WHERE p.school_id=1 AND p.revision_id=? AND p.decision='approved' AND p.actor_id<>?
                """,id,claim.submitterId())!=4) throw conflict("审批记录不完整，无法归档");
            db.update("""
                INSERT INTO campus_archive(school_id,revision_id,claim_no,archive_no) VALUES(1,?,?,?)
                """,id,claim.claimNo(),"DA-"+claim.claimNo().substring(3));
            store.audit(actor.id(),"archive",id);
        }
        if(archive || !accept) purchases.finish(actor,claim,archive);
        notices.outcome(id,stage,claim.submitterId(),archive?"archived":accept?"progress":"rejected");
        if(accept && !archive) notices.pending(id,stage+1);
        return access.get(actor,id);
    }
}
