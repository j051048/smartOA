package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.JointReview.Result;
import static cn.campus.office.platform.OfficeError.*;

@RestController
@Profile("local")
@RequestMapping("/api/v1/claims/{id}/joint-review")
class JointApi {
    private final OfficeStore store;
    private final VoucherStore revisions;
    private final ClaimAccess access;
    private final JointWorker worker;
    private final JointReports reports;
    private final ObjectMapper mapper;
    JointApi(OfficeStore store,VoucherStore revisions,ClaimAccess access,JointWorker worker,JointReports reports,ObjectMapper mapper) {
        this.store=store; this.revisions=revisions; this.access=access;
        this.worker=worker; this.reports=reports; this.mapper=mapper;
    }
    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Result show(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        return reports.view(access.finance(ticket.user(),id));
    }
    @PostMapping @Transactional(isolation=Isolation.READ_COMMITTED)
    public Result retry(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        revisions.lock(id);
        var claim=access.finance(actor,id);
        if(claim.archiveNo()!=null) checkArchiveRetry(body,reports.view(claim));
        else new Fields(body).only();
        worker.enqueue(id);
        FinanceFollowups.resumed(store,id);
        store.audit(actor.id(),"joint_retry",id);
        return reports.view(claim);
    }
    static void checkArchiveRetry(Map<String,Object> body,Result current) {
        var fields=new Fields(body).only("archiveToken");
        if(!body.containsKey("archiveToken"))
            throw conflict("已归档，请刷新页面并确认后再重新核验。归档时的审核记录可在电子档案中查看。");
        if(!current.token().equals(fields.text("archiveToken",64)) || "running".equals(current.status())
            || ("ready".equals(current.status()) && current.documents().stream().noneMatch(d->"failed".equals(d.state()))))
            throw conflict("联合审核结果已变化或无需重试，请刷新页面。");
    }
    @PostMapping("/confirm") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Result confirm(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        revisions.lock(id);
        var claim=access.finance(actor,id);
        if(!claim.canDecide() || claim.stage()!=2) throw forbidden();
        var fields=new Fields(body).only("token","note");
        String token=fields.text("token",64),note=fields.text("note",500);
        if(!token.matches("[0-9a-f]{64}")) throw invalid("请核对联合审核版本");
        var result=reports.view(claim);
        if(!result.canConfirm() || !token.equals(result.token()))
            throw conflict("联合审核已变化、尚未完成或已有意见，请重新读取");
        // Store the reviewed evidence without nesting prior opinions. This never records an approval.
        var snapshot=Map.of("documents",result.documents(),"requirements",result.requirements(),
            "findings",result.findings(),"editVersion",result.editVersion(),"ruleVersion",result.ruleVersion(),
            "amountCents",result.claimAmountCents(),"engine",JointWorker.VERSION);
        store.db.update("""
            INSERT INTO campus_joint_note(school_id,revision_id,source_token,actor_id,actor_name,note,snapshot_json)
            VALUES(1,?,?,?,?,?,?)
            """,id,token,actor.id(),actor.name(),note,mapper.writeValueAsString(snapshot));
        store.audit(actor.id(),"joint_confirm",store.insertedId());
        return reports.view(claim);
    }

    private record Original(long attachment,byte[] digest,String name,byte[] data,String source) {}
    @GetMapping("/{attachmentId}/pages/{page}")
    public ResponseEntity<byte[]> page(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
                                       @PathVariable long attachmentId,@PathVariable int page) {
        access.finance(ticket.user(),id);
        var file=store.db.query("""
            SELECT a.id,a.content_sha256,u.file_name,u.payload,j.source_json FROM campus_attachment a
              JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key AND u.content_sha256=a.content_sha256
              JOIN campus_joint_source j ON j.school_id=a.school_id AND j.revision_id=a.revision_id AND j.attachment_id=a.id
                AND j.content_sha256=a.content_sha256 AND j.state='ready' AND j.engine_version=?
             WHERE a.school_id=1 AND a.revision_id=? AND u.id=?
            """,(r,n)->new Original(r.getLong(1),r.getBytes(2),r.getString(3),r.getBytes(4),r.getString(5)),
            JointWorker.VERSION,id,attachmentId).stream().findFirst().orElseThrow(OfficeError::forbidden);
        var source=worker.read(file.source,file.digest);
        if(source==null || !Arrays.equals(file.digest,OfficeStore.digest(file.data))) throw conflict("材料原件校验失败");
        if(page<1 || page>source.pages()) throw invalid("页码超出范围");
        AttachmentsApi.mediaType(file.name,file.data);
        var jpeg=LocalDocumentProcess.page(file.data,page);
        var actor=store.actor(ticket.token());
        access.finance(actor,id);
        store.audit(actor.id(),"joint_page",file.attachment);
        return ResponseEntity.ok().contentType(MediaType.IMAGE_JPEG).cacheControl(CacheControl.noStore())
            .header("X-Content-Type-Options","nosniff").body(jpeg);
    }
}
