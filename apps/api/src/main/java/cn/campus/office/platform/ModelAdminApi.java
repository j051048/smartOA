package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;

@RestController @Profile("local")
@RequestMapping("/api/v1/admin/models")
class ModelAdminApi {
    private final OfficeStore store;
    private final ModelSettings settings;
    private final ModelMeter meter;
    private final ModelReport reports;

    ModelAdminApi(OfficeStore store,ModelSettings settings,ModelMeter meter,ModelReport reports) {
        this.store=store; this.settings=settings; this.meter=meter; this.reports=reports;
    }
    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public ModelSettings.Config settings(@AuthenticationPrincipal Ticket t) {
        return settings.view(t.user());
    }
    @PostMapping @Transactional(isolation=Isolation.READ_COMMITTED)
    public ModelSettings.Config save(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body) {
        return settings.save(store.writing(t.token(),true),body);
    }
    @PostMapping("/probe")
    public ModelMeter.Outcome probe(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body) {
        return meter.probe(t.token(),body);
    }
    @GetMapping("/usage") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public ModelReport.Report usage(@AuthenticationPrincipal Ticket t,@RequestParam(defaultValue="") String month,
            @RequestParam(defaultValue="") String scene,@RequestParam(defaultValue="") String slot,
            @RequestParam(defaultValue="") String status,@RequestParam(defaultValue="") String rating,
            @RequestParam(defaultValue="1") int page) {
        if(settings.companyManaged())SchoolPoints.requireRoot(t.user());
        else ModelSettings.requireAdmin(t.user());
        return reports.report(month,scene,slot,status,rating,page);
    }
}
