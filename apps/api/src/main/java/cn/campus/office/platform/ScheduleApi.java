package cn.campus.office.platform;

import java.util.List;
import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;

@RestController @Profile("local")
@RequestMapping("/api/v1/schedules")
class ScheduleApi {
    private final ScheduleService service;
    ScheduleApi(ScheduleService service) { this.service=service; }

    @GetMapping
    public List<Schedule> list(@AuthenticationPrincipal Ticket ticket,@RequestParam String from,@RequestParam String to) {
        return service.range(ticket.user(),Schedule.Range.parse(from,to));
    }
    @PostMapping
    public Schedule create(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        return service.create(ticket.token(),Schedule.Create.parse(body));
    }
    @PostMapping("/{id}")
    public Schedule edit(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        return service.edit(ticket.token(),Fields.positive(id),Schedule.Edit.parse(body));
    }
    @PostMapping("/{id}/state")
    public Object change(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        var updated=service.change(ticket.token(),Fields.positive(id),Schedule.Change.parse(body));
        return updated.state().equals("cancelled")?Map.of("ok",true):updated;
    }
}
