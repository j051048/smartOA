package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;

@RestController @Profile("local")
@RequestMapping("/api/v1/claims/{id}/clearance")
class ClearanceApi {
    private final OfficeStore store;
    private final ClaimAccess access;
    private final VoucherStore revisions;
    private final FinanceClearance checks;
    private final FinanceFollowups followups;
    ClearanceApi(OfficeStore store,ClaimAccess access,VoucherStore revisions,FinanceClearance checks,FinanceFollowups followups) {
        this.store=store; this.access=access; this.revisions=revisions; this.checks=checks; this.followups=followups;
    }
    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public FinanceClearance.Report show(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        var claim=access.finance(ticket.user(),id);
        return checks.view(claim,ticket.user(),followups.sources(id,false));
    }
    @PostMapping @Transactional(isolation=Isolation.READ_COMMITTED)
    public Map<String,Boolean> save(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        revisions.lock(id);
        checks.save(access.finance(actor,id),actor,body);
        return Map.of("ok",true);
    }
}
