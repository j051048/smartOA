package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

/** Read-only projection of existing checks. Never serialize reviewer histories, OCR text or write tokens here. */
@RestController
@Profile("local")
@RequestMapping("/api/v1/claims/{id}/brief")
class ApprovalBriefApi {
    private final OfficeStore store;
    private final ClaimAccess access;
    private final VoucherStore vouchers;
    private final ApprovalSummary summary;

    ApprovalBriefApi(OfficeStore store,ClaimAccess access,VoucherStore vouchers,ApprovalSummary summary) {
        this.store=store; this.access=access; this.vouchers=vouchers; this.summary=summary;
    }

    static boolean showReceipt(OfficeStore.Account actor,ClaimAccess.Claim claim,String scope) {
        // The scope is derived from this revision's assignment AFTER checking the caller's visibility.
        return actor.id()!=claim.submitterId() &&
            ((scope.equals("preview") && actor.has("department_head")) ||
             (scope.equals("full") && (actor.has("school_leader") || actor.has("finance"))));
    }
    static boolean declared(String code) {
        return "receipt".equals(code) || "acceptance".equals(code);
    }

    @GetMapping
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public ApprovalSummary.Brief read(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
                                      @RequestParam(defaultValue="false") boolean compact) {
        var actor=ticket.user();
        var claim=access.get(actor,id);
        boolean linesAllowed=!compact && showReceipt(actor,claim,access.contractScope(actor,claim));
        return summary.summarize(actor,claim,linesAllowed);
    }

    private void requireReceipt(OfficeStore.Account actor,long id,long file) {
        var claim=access.get(actor,id);
        if(!showReceipt(actor,claim,access.contractScope(actor,claim)) ||
            claim.attachments().stream().noneMatch(a->a.id()==file && declared(a.code()))) throw forbidden();
    }

    @GetMapping("/receipts/{attachmentId}/pages/{page}")
    public ResponseEntity<byte[]> page(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
            @PathVariable long attachmentId,@PathVariable int page) {
        requireReceipt(ticket.user(),id,attachmentId);
        var source=vouchers.original(id,attachmentId);
        if(!"receipt".equals(source.facts().kind())) throw forbidden();
        if(page<1 || page>source.facts().pages()) throw invalid("签收单页码超出范围");
        var jpeg=LocalDocumentProcess.page(source.bytes(),page);
        var actor=store.actor(ticket.token());
        requireReceipt(actor,id,attachmentId);
        store.audit(actor.id(),"voucher_page",source.attachment());
        return ResponseEntity.ok().contentType(MediaType.IMAGE_JPEG).cacheControl(CacheControl.noStore())
            .header("X-Content-Type-Options","nosniff").body(jpeg);
    }
}
