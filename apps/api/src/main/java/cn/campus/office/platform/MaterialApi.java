package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;

@RestController
@Profile("local")
@RequestMapping("/api/v1/admin/material-policies")
class MaterialApi {
    private final OfficeStore store;
    private final MaterialCatalog catalog;
    MaterialApi(OfficeStore store,MaterialCatalog catalog) { this.store=store; this.catalog=catalog; }

    @GetMapping @Transactional(readOnly=true)
    public Object history(@AuthenticationPrincipal Ticket ticket) {
        if(!ticket.user().has("super_admin")) throw OfficeError.forbidden();
        return catalog.history();
    }

    @GetMapping("/reminders") @Transactional(readOnly=true)
    public Object reminders(@AuthenticationPrincipal Ticket ticket) {
        if(!ticket.user().has("super_admin")) throw OfficeError.forbidden();
        return catalog.reminders();
    }

    private static Fields publication(Map<String,Object> data) {
        return new Fields(data).only("baseVersion","name","rules","formal","confirmFormal","basis");
    }

    @PostMapping("/preview")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public MaterialImpact.View preview(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> data) {
        if(!ticket.user().has("super_admin")) throw OfficeError.forbidden();
        return catalog.impact(publication(data));
    }

    @PostMapping @Transactional
    public Object publish(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> data) {
        var actor=store.writing(ticket.token(),true);
        if(!actor.has("super_admin")) throw OfficeError.forbidden();
        return catalog.publish(actor.id(),publication(data));
    }
}
