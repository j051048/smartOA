package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;

@RestController @Profile("local")
@RequestMapping("/api/v1/repairs")
class RepairApi {
    private final RepairOrders repairs;
    private final OfficeStore store;
    RepairApi(RepairOrders repairs,OfficeStore store) { this.repairs=repairs; this.store=store; }

    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Object list(@AuthenticationPrincipal Ticket ticket) {
        return repairs.list(ticket.user(),false);
    }
    @GetMapping("/{id}") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Object detail(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
                         @RequestParam(required=false) Integer assignment) {
        return repairs.detail(ticket.user(),id,assignment);
    }
    @PostMapping("/{id}/remind") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object remind(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        return repairs.remind(actor,id,new Fields(body).only("version").id("version"));
    }
    @GetMapping("/{id}/draft") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Object draft(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        return repairs.draft(ticket.user(),id);
    }
    @PostMapping @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object create(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        return repairs.create(store.writing(ticket.token(),false),body);
    }
    @PostMapping("/{id}/actions") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object act(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        return repairs.act(store.writing(ticket.token(),false),id,body);
    }
}
