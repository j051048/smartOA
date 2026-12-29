package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;

@RestController @Profile("local")
@RequestMapping("/api/v1")
@Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
class BookingApi {
    private final OfficeStore store;
    private final VenueService venues;
    private final BookingService bookings;
    BookingApi(OfficeStore store,VenueService venues,BookingService bookings) {
        this.store=store; this.venues=venues; this.bookings=bookings;
    }
    @GetMapping("/venues")
    public Object catalog(@AuthenticationPrincipal Ticket ticket) { return venues.catalog(ticket.user()); }
    @GetMapping("/venues/{id}/availability")
    public Object availability(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestParam String date) {
        return venues.availability(ticket.user(),id,date);
    }
    @PostMapping("/venues") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object add(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        return venues.save(store.writing(ticket.token(),false),0,body);
    }
    @PostMapping("/venues/{id}") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object edit(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        if(id<1) throw OfficeError.invalid("请核对场馆编号");
        return venues.save(store.writing(ticket.token(),false),id,body);
    }
    @GetMapping("/bookings")
    public Object list(@AuthenticationPrincipal Ticket ticket) { return bookings.list(ticket.user(),false); }
    @GetMapping("/bookings/{id}")
    public Object detail(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        return bookings.detail(ticket.user(),id);
    }
    @PostMapping("/bookings/check")
    public Object check(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        return venues.check(ticket.user(),body);
    }
    @PostMapping("/bookings") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object apply(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        return bookings.create(store.writing(ticket.token(),false),body);
    }
    @PostMapping("/bookings/{id}/actions") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object act(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        return bookings.act(store.writing(ticket.token(),false),id,body);
    }
}
