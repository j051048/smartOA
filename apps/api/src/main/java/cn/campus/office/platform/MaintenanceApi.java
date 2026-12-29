package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

@RestController @Profile("local")
@RequestMapping("/api/v1/admin/maintenance")
class MaintenanceApi {
    private final OfficeStore store;
    private final MaintenanceJobs jobs;
    MaintenanceApi(OfficeStore store,MaintenanceJobs jobs) { this.store=store; this.jobs=jobs; }

    static void authorize(OfficeStore.Account actor) {
        if(!actor.enabled() || !actor.has("super_admin")) throw forbidden();
    }
    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public MaintenanceJobs.Report read(@AuthenticationPrincipal Ticket ticket) {
        authorize(ticket.user());
        return jobs.report();
    }
    @PostMapping @Transactional(isolation=Isolation.READ_COMMITTED)
    public MaintenanceJobs.Report run(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        authorize(ticket.user());
        var action=new Fields(body).only("action").text("action",10);
        // Revalidate the session and grants after obtaining the same lock used by business writers.
        var actor=store.writing(ticket.token(),action.equals("apply"));
        authorize(actor);
        switch(action) {
            case "preview","apply" -> jobs.clean(actor.id(),action.equals("apply"));
            case "sync" -> {
                jobs.syncBookings();
                store.audit(actor.id(),"maintenance_sync",OfficeStore.SCHOOL);
            }
            default -> throw invalid("请选择试算、清理或同步场馆预约");
        }
        return jobs.report();
    }
}
