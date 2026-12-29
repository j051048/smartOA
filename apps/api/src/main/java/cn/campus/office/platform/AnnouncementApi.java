package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;

@RestController @Profile("local")
@RequestMapping("/api/v1/announcements")
@Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
class AnnouncementApi {
    private final OfficeStore store;
    private final AnnouncementService service;
    AnnouncementApi(OfficeStore store,AnnouncementService service) { this.store=store; this.service=service; }

    @GetMapping("/audience")
    public Object audience(@AuthenticationPrincipal Ticket ticket) { return service.audience(ticket.user()); }
    @GetMapping("/inbox")
    public Object inbox(@AuthenticationPrincipal Ticket ticket) { return service.inbox(ticket.user(),false); }
    @GetMapping("/sent")
    public Object sent(@AuthenticationPrincipal Ticket ticket) { return service.sent(ticket.user()); }
    @GetMapping("/{id}")
    public Object detail(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        return service.detail(ticket.user(),id);
    }
    @PostMapping @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object publish(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        return service.publish(store.writing(ticket.token(),false),body);
    }
    @PostMapping("/{id}/open") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object open(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        return service.receive(store.writing(ticket.token(),false),id,false,body);
    }
    @PostMapping("/{id}/ack") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object ack(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        return service.receive(store.writing(ticket.token(),false),id,true,body);
    }
    @PostMapping("/{id}/remind") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object remind(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        return service.remind(store.writing(ticket.token(),false),id,body);
    }
    @PostMapping("/{id}/export") @Transactional(isolation=Isolation.REPEATABLE_READ)
    public ResponseEntity<byte[]> export(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
                                         @RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        AnnouncementRules.manager(actor);
        var scope=new Fields(body).only("scope").text("scope",7);
        if(!Set.of("all","pending").contains(scope)) throw OfficeError.invalid("请选择导出范围");
        var detail=service.detail(actor,id);
        var file=AnnouncementWorkbook.export(detail,scope.equals("pending"));
        store.audit(actor.id(),"announcement_export_"+scope,id);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
            .contentType(MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
            .header(HttpHeaders.CONTENT_DISPOSITION,"attachment; filename=\""+detail.row().no()+"-"+scope+".xlsx\"")
            .body(file);
    }
}
