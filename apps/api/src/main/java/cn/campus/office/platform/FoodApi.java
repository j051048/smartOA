package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;

@RestController @Profile("local")
@RequestMapping("/api/v1/food")
class FoodApi {
    private final FoodService food;
    private final OfficeStore store;
    FoodApi(FoodService food,OfficeStore store) { this.food=food; this.store=store; }

    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public FoodService.Board board(@AuthenticationPrincipal Ticket ticket) {
        return food.board(ticket.user());
    }
    @GetMapping("/{id}") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public FoodService.Detail detail(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        return food.detail(ticket.user(),id);
    }
    @PostMapping @Transactional(isolation=Isolation.READ_COMMITTED)
    public FoodService.Detail create(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        SchoolModules.current(store).require("food");
        return food.create(actor,body);
    }
    @PostMapping("/{id}/actions") @Transactional(isolation=Isolation.READ_COMMITTED)
    public FoodService.Detail act(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        return food.act(store.writing(ticket.token(),false),id,body);
    }
    @PostMapping("/publish") @Transactional(isolation=Isolation.READ_COMMITTED)
    public FoodService.Board publish(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        SchoolModules.current(store).require("food");
        return food.publish(actor,body);
    }
}
