package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.Budgets.*;

@RestController @Profile("local")
@RequestMapping("/api/v1/budgets")
@Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
class BudgetApi {
    private final OfficeStore store;
    private final BudgetService budgets;
    BudgetApi(OfficeStore store,BudgetService budgets) { this.store=store; this.budgets=budgets; }

    private static void require(Account user,String role) {
        if(!user.has(role) || user.has("administrator") || user.has("super_admin")) throw OfficeError.forbidden();
    }
    @GetMapping
    public Overview overview(@AuthenticationPrincipal Ticket ticket,@RequestParam(required=false) Integer year,
                             @RequestParam(required=false) Integer version) {
        require(ticket.user(),"finance");
        return budgets.overview(year==null?currentYear():year,version);
    }
    @PostMapping @Transactional(isolation=Isolation.READ_COMMITTED)
    public Overview publish(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var user=store.writing(ticket.token(),true);
        require(user,"finance");
        SchoolModules.current(store).require("budgets");
        return budgets.publish(user,Plan.parse(body,currentYear()));
    }
    @GetMapping("/options")
    public Options options(@AuthenticationPrincipal Ticket ticket) {
        require(ticket.user(),"teacher");
        return budgets.options(ticket.user());
    }
    @GetMapping("/ledger")
    public Ledger ledger(@AuthenticationPrincipal Ticket ticket,@RequestParam int year,
                         @RequestParam(required=false) Long unitId,@RequestParam(defaultValue="") String projectCode,
                         @RequestParam(defaultValue="") String kind,@RequestParam(defaultValue="") String q,
                         @RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="15") int size) {
        require(ticket.user(),"finance");
        return budgets.ledger(year,unitId,projectCode,kind,q,page,size);
    }
}
