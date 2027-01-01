package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;

@RestController @Profile("local")
@RequestMapping("/api/v1")
class MealApi {
    private final OfficeStore store;
    private final MealDuties duties;
    private final MealService meals;
    private final MealRoster roster;
    MealApi(OfficeStore store,MealDuties duties,MealService meals,MealRoster roster) {
        this.store=store; this.duties=duties; this.meals=meals; this.roster=roster;
    }

    @GetMapping("/meals/ledger") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public MealRoster.Ledger ledger(@AuthenticationPrincipal Ticket t,@RequestParam String month,
                                     @RequestParam(required=false) Long hallId) {
        return roster.ledger(t.user(),month,hallId);
    }

    @PostMapping("/meals/rotation") @Transactional(isolation=Isolation.READ_COMMITTED)
    public MealRotation.Result rotate(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body) {
        var actor=store.writing(t.token(),true);
        SchoolModules.current(store).require("meals");
        return roster.publish(actor,body);
    }

    @PostMapping("/meals/requirements/{id}/{action:notify|close}") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Map<String,Boolean> requirement(@AuthenticationPrincipal Ticket t,@PathVariable long id,
                                            @PathVariable String action,@RequestBody Map<String,Object> body) {
        roster.update(store.writing(t.token(),true),id,action,body);
        return Map.of("ok",true);
    }

    @GetMapping("/food/roles") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public MealDuties.Roles roles(@AuthenticationPrincipal Ticket t) { return duties.roles(t.user()); }

    @PostMapping("/food/roles") @Transactional(isolation=Isolation.READ_COMMITTED)
    public MealDuties.Roles configure(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body) {
        var actor=store.writing(t.token(),true);
        // Keep existing duty handovers, revocation and proxy cancellation available after closing intake.
        Object action=body.get("action");
        if(!"restore".equals(action) && !"revoke".equals(action) && !"replace".equals(action))
            SchoolModules.current(store).require("food");
        return duties.configure(actor,body);
    }

    @GetMapping("/meals") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public MealService.Board list(@AuthenticationPrincipal Ticket t,@RequestParam(defaultValue="false") boolean personal) {
        return meals.board(t.user(),personal);
    }

    @GetMapping("/meals/{id}") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public MealService.Detail detail(@AuthenticationPrincipal Ticket t,@PathVariable long id) { return meals.detail(t.user(),id); }

    @PostMapping("/meals") @Transactional(isolation=Isolation.READ_COMMITTED)
    public MealService.Detail plan(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body) {
        var actor=store.writing(t.token(),true);
        SchoolModules.current(store).require("meals");
        return meals.plan(actor,body);
    }

    @PostMapping("/meals/{id}/{action:change|cancel|submit|remind}") @Transactional(isolation=Isolation.READ_COMMITTED)
    public MealService.Detail act(@AuthenticationPrincipal Ticket t,@PathVariable long id,@PathVariable String action,
                                  @RequestBody Map<String,Object> body) {
        return meals.act(store.writing(t.token(),action.equals("change") || action.equals("cancel")),id,action,body);
    }
}
