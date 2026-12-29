package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.ContractReview.*;
import static cn.campus.office.platform.OfficeError.*;

@RestController
@Profile("local")
@RequestMapping("/api/v1/claims/{id}/contracts")
class ContractApi {
    private final OfficeStore store;
    private final ClaimAccess access;
    private final ContractWorker worker;
    private final ObjectMapper mapper;
    private final RiskCenterReports reports;
    private final QualitySamples samples;
    ContractApi(OfficeStore store,ClaimAccess access,ContractWorker worker,ObjectMapper mapper,RiskCenterReports reports,QualitySamples samples) {
        this.samples=samples;
        this.store=store; this.access=access; this.worker=worker; this.mapper=mapper; this.reports=reports;
    }

    private ClaimAccess.Claim locked(Account actor,long id) {
        if(!actor.has("finance") || store.db.queryForList("""
            SELECT id FROM campus_claim_revision WHERE school_id=1 AND id=? FOR UPDATE
            """,Long.class,id).isEmpty()) throw forbidden();
        var claim=access.get(actor,id);
        if(!access.contractScope(actor,claim).equals("full")) throw forbidden();
        return claim;
    }
    @GetMapping @Transactional(readOnly=true)
    public Report show(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        return report(ticket.user(),access.get(ticket.user(),id));
    }

    @PostMapping @Transactional
    public Report retry(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        new Fields(body).only();
        var actor=store.writing(ticket.token(),false);
        var claim=locked(actor,id);
        if(claim.attachments().stream().noneMatch(f->"contract".equals(f.code()))) throw invalid("本单没有合同");
        worker.enqueue(id);
        store.audit(actor.id(),"contract_retry",id);
        return report(actor,claim);
    }

    @PostMapping("/{attachmentId}/review") @Transactional
    public Report review(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@PathVariable long attachmentId,
                         @RequestBody Map<String,Object> data) {
        var actor=store.writing(ticket.token(),false);
        var claim=locked(actor,id);
        if(!claim.canDecide() || claim.stage()!=2) throw forbidden();
        var input=Disposition.parse(data);
        record Task(int attempt,String state,boolean reviewed) {}
        var task=store.db.query("""
            SELECT q.attempt_count,q.state,d.task_id IS NOT NULL FROM campus_risk_task q
            JOIN campus_contract_report r ON r.school_id=q.school_id AND r.task_id=q.id AND r.attachment_id=q.attachment_id
            JOIN campus_attachment a ON a.school_id=q.school_id AND a.id=q.attachment_id AND a.revision_id=q.revision_id
            JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key AND u.content_sha256=r.source_sha256
            LEFT JOIN campus_contract_disposition d ON d.school_id=q.school_id AND d.task_id=q.id
            WHERE q.school_id=1 AND q.kind='contract' AND q.revision_id=? AND q.id=? AND u.id=?
              AND a.material_code='contract' AND a.content_sha256=r.source_sha256 FOR UPDATE
            """,(rs,n)->new Task(rs.getInt(1),rs.getString(2),rs.getBoolean(3)),id,input.taskId(),attachmentId)
            .stream().findFirst().orElseThrow(OfficeError::forbidden);
        if(task.reviewed) throw conflict("该合同已经复核，请刷新记录");
        if(task.attempt!=input.attempt() || input.manual()==task.state.equals("succeeded"))
            throw conflict("识别结果已变化，请刷新并重新核对");
        if(input.manual() && !Set.of("queued","running","failed").contains(task.state))
            throw conflict("当前状态不能登记人工处置");
        store.db.update("""
            INSERT INTO campus_contract_disposition(task_id,school_id,attempt,reviewer_id,reviewer_name,manual,summary,decisions)
            VALUES(?,1,?,?,?,?,?,?)
            """,input.taskId(),input.attempt(),actor.id(),actor.name(),input.manual(),input.summary(),
            mapper.writeValueAsString(input.decisions()));
        store.audit(actor.id(),input.manual()?"contract_manual":"contract_review",input.taskId());
        var result=report(actor,claim);
        if(!input.manual()) result.documents().stream().filter(doc->doc.taskId()==input.taskId()).findFirst()
            .ifPresent(doc->samples.collect(actor.id(),()->QualitySamples.contract(doc,claim.amountCents())));
        return result;
    }

    @GetMapping("/{attachmentId}/pages/{page}")
    public ResponseEntity<byte[]> page(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
                                        @PathVariable long attachmentId,@PathVariable int page) {
        var report=report(ticket.user(),access.get(ticket.user(),id));
        if(report.scope().equals("summary")) throw forbidden();
        var document=report.documents().stream().filter(d->d.id()==attachmentId).findFirst().orElseThrow(OfficeError::forbidden);
        if(page<1 || page>document.pages()) throw invalid("该页暂不可预览，请下载原件核对");
        var file=worker.source(id,attachmentId);
        byte[] jpeg=LocalDocumentProcess.page(file.body(),page);
        // Rendering runs without a connection or lock. Recheck a possibly changed session before returning bytes.
        var actor=store.actor(ticket.token());
        if(access.contractScope(actor,access.get(actor,id)).equals("summary")) throw forbidden();
        store.audit(actor.id(),"contract_page",document.taskId());
        return ResponseEntity.ok().contentType(MediaType.IMAGE_JPEG).cacheControl(CacheControl.noStore())
            .header("X-Content-Type-Options","nosniff").body(jpeg);
    }

    private Report report(Account actor,ClaimAccess.Claim claim) {
        String scope=access.contractScope(actor,claim);
        boolean full=scope.equals("full"),summary=scope.equals("summary");
        long count=claim.attachments().stream().filter(a->a.code().equals("contract")).count();
        var raw=reports.contracts(List.of(claim.id())).getOrDefault(claim.id(),List.of());
        boolean complete=raw.stream().allMatch(d->d.review()!=null);
        var docs=raw.stream().map(d->new Document(d.id(),d.name(),d.taskId(),d.attempt(),d.state(),d.error(),d.cached(),
            summary?null:d.engine(),summary?0:d.pages(),
            d.analysis()==null?null:actor.id()==claim.submitterId()?d.analysis().previewOnly():
                d.analysis().forViewer(summary,claim.amountCents(),count>1),
            full?d.review():null)).toList();
        if(docs.size()!=count) throw conflict("合同清单有变化，请刷新报账详情");
        String status=docs.stream().anyMatch(d->d.state().equals("running"))?"running":
            docs.stream().anyMatch(d->d.state().equals("failed"))?"failed":
            docs.isEmpty() || docs.stream().anyMatch(d->d.state().equals("not_run"))?"not_run":"ready";
        return new Report(status,full && actor.has("finance") && claim.canDecide() && claim.stage()==2,complete,scope,docs);
    }
}
