package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;

@RestController @Profile("local")
@RequestMapping("/api/v1/leaves")
class LeaveApi {
    private final OfficeStore store;
    private final LeaveService service;
    private final LeavePolicy policy;
    private final LeaveAttendance attendance;
    LeaveApi(OfficeStore store,LeaveService service,LeavePolicy policy,LeaveAttendance attendance) {
        this.store=store; this.service=service; this.policy=policy; this.attendance=attendance;
    }
    @GetMapping("/policy") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public LeavePolicy.Policy settings(@AuthenticationPrincipal Ticket ticket,@RequestParam int year) {
        return policy.policy(ticket.user(),year);
    }
    @PostMapping("/policy") @Transactional(isolation=Isolation.READ_COMMITTED)
    public LeavePolicy.Policy configure(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        return policy.update(store.writing(ticket.token(),true),body);
    }
    @GetMapping("/attendance") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public LeaveAttendance.Report report(@AuthenticationPrincipal Ticket ticket,@RequestParam int year,@RequestParam int month,
        @RequestParam(defaultValue="false") boolean mine) {
        return attendance.report(ticket.user(),year,month,mine);
    }

    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Object list(@AuthenticationPrincipal Ticket ticket) {
        return service.list(ticket.user(),false);
    }
    @GetMapping("/{id}") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Object detail(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        return service.detail(ticket.user(),id);
    }
    @PostMapping("/check") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Object check(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        return service.check(ticket.user(),body);
    }
    @PostMapping @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object create(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        return service.create(store.writing(ticket.token(),false),body);
    }
    @PostMapping("/{id}/actions") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object act(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        return service.act(store.writing(ticket.token(),false),id,body);
    }
}
