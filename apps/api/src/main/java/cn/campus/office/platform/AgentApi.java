package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;

@RestController @Profile("local")
@RequestMapping("/api/v1")
class AgentApi {
    private final OfficeStore store;
    private final AgentCredits credits;
    private final AgentRuns runs;
    private final AgentUsage usage;
    AgentApi(OfficeStore store,AgentCredits credits,AgentRuns runs,AgentUsage usage) {
        this.store=store; this.credits=credits; this.runs=runs; this.usage=usage;
    }
    @GetMapping("/agents") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public AgentCredits.Center center(@AuthenticationPrincipal Ticket t) { return credits.center(t.user()); }

    @GetMapping("/admin/agents") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public AgentCredits.Admin admin(@AuthenticationPrincipal Ticket t) { return credits.admin(t.user()); }

    @PostMapping("/admin/agents") @Transactional(isolation=Isolation.READ_COMMITTED)
    public AgentCredits.Admin configure(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body) {
        return credits.configure(store.writing(t.token(),true),body);
    }
    @PostMapping("/agents/runs") @Transactional(isolation=Isolation.READ_COMMITTED)
    public AgentRuns.Run run(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body) {
        return runs.run(store.writing(t.token(),false),body);
    }
    @GetMapping("/agents/runs/{id}") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public AgentRuns.Run detail(@AuthenticationPrincipal Ticket t,@PathVariable long id) {
        return runs.get(t.user(),id);
    }
    @GetMapping("/agents/usage") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public AgentUsage.Report usage(@AuthenticationPrincipal Ticket t,@RequestParam(required=false) String from,
            @RequestParam(required=false) String to,@RequestParam(defaultValue="agent") String group,
            @RequestParam(defaultValue="") String key,@RequestParam(defaultValue="1") int page,
            @RequestParam(defaultValue="false") boolean mine) {
        return usage.report(t.user(),from,to,group,key,page,mine);
    }
}
