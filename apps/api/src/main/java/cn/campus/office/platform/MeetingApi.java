package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;

@RestController @Profile("local")
@RequestMapping("/api/v1/meetings")
@Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
class MeetingApi {
    private final OfficeStore store;
    private final MeetingService service;
    private final MeetingTasks tasks;
    MeetingApi(OfficeStore store,MeetingService service,MeetingTasks tasks) {
        this.store=store; this.service=service; this.tasks=tasks;
    }

    @GetMapping("/tasks")
    public java.util.List<MeetingTasks.Row> tasks(@AuthenticationPrincipal Ticket ticket) {
        return tasks.list(ticket.user(),false);
    }
    @GetMapping("/tasks/{id}")
    public MeetingTasks.Detail task(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        return tasks.detail(ticket.user(),id);
    }
    @PostMapping("/{id}/minutes") @Transactional(isolation=Isolation.READ_COMMITTED)
    public MeetingService.HostedDetail minutes(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
                                                @RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        tasks.publish(actor,id,body,true);
        return service.attendance(actor,id);
    }
    @PostMapping("/{id}/tasks") @Transactional(isolation=Isolation.READ_COMMITTED)
    public MeetingService.HostedDetail append(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
                                               @RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        tasks.publish(actor,id,body,false);
        return service.attendance(actor,id);
    }
    @PostMapping("/tasks/{id}/actions") @Transactional(isolation=Isolation.READ_COMMITTED)
    public MeetingTasks.Detail decide(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
                                       @RequestBody Map<String,Object> body) {
        return tasks.decide(store.writing(ticket.token(),false),id,body);
    }

    @GetMapping("/audience")
    public Object audience(@AuthenticationPrincipal Ticket ticket) { return service.audience(ticket.user()); }
    @GetMapping("/mine")
    public Object mine(@AuthenticationPrincipal Ticket ticket) { return service.mine(ticket.user(),false); }
    @GetMapping("/{id}")
    public Object detail(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        return service.detail(ticket.user(),id);
    }
    @GetMapping("/hosted")
    public Object hosted(@AuthenticationPrincipal Ticket ticket) { return service.hosted(ticket.user()); }
    @GetMapping("/{id}/attendance")
    public Object attendance(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        return service.attendance(ticket.user(),id);
    }
    @PostMapping @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object publish(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        return service.publish(store.writing(ticket.token(),false),body);
    }
    @PostMapping("/{id}/code") @Transactional(isolation=Isolation.READ_COMMITTED)
    public ResponseEntity<MeetingService.MeetingCode> code(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
                                                          @RequestBody Map<String,Object> body) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(service.issue(store.writing(ticket.token(),false),id,body));
    }
    @PostMapping("/{id}/check-in") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object checkIn(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        return service.checkIn(store.writing(ticket.token(),false),id,body);
    }
    @PostMapping("/{id}/export") @Transactional(isolation=Isolation.REPEATABLE_READ)
    public ResponseEntity<byte[]> export(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
                                         @RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        new Fields(body).only();
        var meeting=service.attendance(actor,id);
        var file=MeetingWorkbook.export(meeting);
        store.audit(actor.id(),"meeting_export",id);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
            .contentType(MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
            .header(HttpHeaders.CONTENT_DISPOSITION,"attachment; filename=\""+meeting.row().base().no()+"-attendance.xlsx\"")
            .body(file);
    }
}
