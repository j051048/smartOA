package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.forbidden;

@RestController
@Profile("local")
@RequestMapping("/api/v1")
class RiskPolicyApi {
    private final OfficeStore store;
    private final RiskPolicies policies;
    RiskPolicyApi(OfficeStore store,RiskPolicies policies) { this.store=store; this.policies=policies; }

    @GetMapping("/risk/current") @Transactional(readOnly=true)
    public Object current() {
        var active=policies.current();
        return Map.of("version",active.version(),"thresholdCents",active.thresholdCents(),"thresholdBasis",active.thresholdBasis());
    }
    @GetMapping("/admin/risk-policies") @Transactional(readOnly=true)
    public Object history(@AuthenticationPrincipal Ticket ticket) {
        if(!ticket.user().has("super_admin")) throw forbidden();
        return policies.history();
    }
    @PostMapping("/admin/risk-policies") @Transactional
    public Object publish(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),true);
        if(!actor.has("super_admin")) throw forbidden();
        return policies.publish(actor,new Fields(body));
    }
}
