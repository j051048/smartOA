package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;

@RestController
@Profile("local")
@RequestMapping("/api/v1/notifications")
class NoticeApi {
    private final OfficeStore store;
    private final NoticeService notices;
    NoticeApi(OfficeStore store,NoticeService notices) { this.store=store; this.notices=notices; }

    @GetMapping @Transactional(readOnly=true)
    public Object list(@AuthenticationPrincipal Ticket ticket) {
        var items=notices.list(ticket.user());
        return Map.of("items",items,"unread",items.stream().filter(n->!n.read()).count());
    }

    @GetMapping("/unread") @Transactional(readOnly=true)
    public Object unread(@AuthenticationPrincipal Ticket ticket) {
        return Map.of("unread",notices.unread(ticket.user()));
    }

    @PostMapping("/{id}/open") @Transactional
    public Object open(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        new Fields(body).only();
        return notices.open(store.writing(ticket.token(),false),id);
    }

    @PostMapping("/read-all") @Transactional
    public Object readAll(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        new Fields(body).only();
        notices.readAll(store.writing(ticket.token(),false));
        return Map.of("ok",true);
    }
}
