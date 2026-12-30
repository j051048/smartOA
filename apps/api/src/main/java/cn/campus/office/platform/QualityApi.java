package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.QualityService.Center;
import cn.campus.office.platform.QualityReview.Run;
import cn.campus.office.platform.ModelSettings.Config;

@RestController @Profile("local")
@RequestMapping("/api/v1/admin/models/quality")
@Transactional(isolation=Isolation.READ_COMMITTED)
class QualityApi {
    private final OfficeStore store;
    private final QualityService service;
    private final QualitySamples samples;

    QualityApi(OfficeStore store,QualityService service,QualitySamples samples) {
        this.store=store; this.service=service; this.samples=samples;
    }
    private OfficeStore.Account write(Ticket t) {
        var actor=store.writing(t.token(),true);
        ModelSettings.requireAdmin(actor);
        return actor;
    }
    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Center read(@AuthenticationPrincipal Ticket t) {
        ModelSettings.requireAdmin(t.user());
        return service.center();
    }
    @PostMapping("/sample")
    public Center sample(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body) {
        samples.edit(write(t),body);
        return service.center();
    }
    @PostMapping("/run")
    public Run start(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body) {
        service.requireLocalModelAdmin();
        return service.start(write(t),body);
    }
    @GetMapping("/run") @Transactional(readOnly=true)
    public Run detail(@AuthenticationPrincipal Ticket t,@RequestParam long id) {
        service.requireLocalModelAdmin();
        ModelSettings.requireAdmin(t.user());
        return service.row(Fields.positive(id)).render(true);
    }
    @PostMapping("/publish")
    public Config publish(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body) {
        service.requireLocalModelAdmin();
        return service.publish(write(t),body);
    }
    @PostMapping("/rollback")
    public Config rollback(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body) {
        service.requireLocalModelAdmin();
        return service.rollback(write(t),body);
    }
    @PostMapping("/ack")
    public Center acknowledge(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body) {
        service.requireLocalModelAdmin();
        service.acknowledge(write(t),body);
        return service.center();
    }
}
