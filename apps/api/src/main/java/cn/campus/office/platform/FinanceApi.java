package cn.campus.office.platform;

import java.time.Instant;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.FinanceReview.Result;
import static cn.campus.office.platform.OfficeError.*;

@RestController
@Profile("local")
@RequestMapping("/api/v1/claims/{id}/review")
class FinanceApi {
    private final OfficeStore store;
    private final ClaimAccess access;
    private final FinanceWorker worker;
    private final VoucherStore vouchers;
    private final RiskPolicies policies;

    private final JointReports joint;
    FinanceApi(OfficeStore store,ClaimAccess access,FinanceWorker worker,VoucherStore vouchers,RiskPolicies policies,JointReports joint) {
        this.joint=joint;
        this.store=store; this.access=access; this.worker=worker; this.vouchers=vouchers; this.policies=policies;
    }

    private ClaimAccess.Claim authorized(Account actor,long id) { return access.finance(actor,id); }

    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Result show(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        return vouchers.view(authorized(ticket.user(),id),null);
    }

    @PostMapping @Transactional
    public Result run(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        new Fields(body).only();
        var actor=store.writing(ticket.token(),false);
        vouchers.lock(id);
        var claim=authorized(actor,id);
        worker.enqueue(id);
        FinanceFollowups.resumed(store,id);
        store.audit(actor.id(),"finance_review",id);
        return vouchers.view(claim,null);
    }

    @PostMapping("/preview") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Result preview(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        return vouchers.correct(authorized(ticket.user(),id),ticket.user(),VoucherChanges.parse(body,false),false);
    }

    @PostMapping("/corrections") @Transactional
    public Result correct(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        vouchers.lock(id);
        var claim=authorized(actor,id);
        return vouchers.correct(claim,actor,VoucherChanges.parse(body,true),true);
    }

    @GetMapping("/{attachmentId}/pages/{page}")
    public ResponseEntity<byte[]> page(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
                                        @PathVariable long attachmentId,@PathVariable int page) {
        authorized(ticket.user(),id);
        var source=vouchers.original(id,attachmentId);
        if(page<1 || page>source.facts().pages()) throw invalid("页码超出票据页数");
        var jpeg=LocalDocumentProcess.page(source.bytes(),page);
        var actor=store.actor(ticket.token());
        authorized(actor,id);
        store.audit(actor.id(),"voucher_page",source.attachment());
        return ResponseEntity.ok().contentType(MediaType.IMAGE_JPEG).cacheControl(CacheControl.noStore())
            .header("X-Content-Type-Options","nosniff").body(jpeg);
    }

    @GetMapping("/export") @Transactional(isolation=Isolation.REPEATABLE_READ)
    public ResponseEntity<byte[]> export(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        var actor=store.writing(ticket.token(),false);
        var claim=authorized(actor,id);
        var result=vouchers.view(claim,null);
        if(Set.of("running","not_run").contains(result.status())) throw conflict("请先完成票据识别，再导出审核报告");
        byte[] workbook=VoucherWorkbook.write(claim,result,policies.forClaim(id).version(),actor.name(),Instant.now(),
            joint.view(claim,result));
        store.audit(actor.id(),"voucher_export",id);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
            .contentType(MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
            .header("X-Content-Type-Options","nosniff")
            .header(HttpHeaders.CONTENT_DISPOSITION,"attachment; filename=\"review-"+claim.claimNo()+"-R"+claim.revision()+".xlsx\"")
            .body(workbook);
    }
}
