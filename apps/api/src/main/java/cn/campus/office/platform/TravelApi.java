package cn.campus.office.platform;

import java.util.*;
import com.fasterxml.jackson.annotation.JsonUnwrapped;
import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@RestController @Profile("local")
@RequestMapping("/api/v1/travels")
class TravelApi {
    private final TravelService service;
    private final TravelBook book;
    private final TravelCash cash;
    private final ObjectMapper mapper;
    TravelApi(TravelService service,TravelBook book,TravelCash cash,ObjectMapper mapper) {
        this.service=service;this.book=book;this.cash=cash;this.mapper=mapper;
    }
    record Board(String today,boolean canApply,boolean canConfigure,TravelRules.Policy policy,List<TravelBook.Row> rows){}
    record Detail(@JsonUnwrapped TravelBook.Row row,boolean canExport,TravelRules.Policy policy,List<String> actions,
                  List<PaymentBook.Cashier> cashiers,String head,String finance,String leader,String cashier,TravelRules.Expense expense,
                  List<TravelCash.Money> money,List<TravelCash.Entry> entries,List<PurchaseApi.Event> history){}
    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Board board(@AuthenticationPrincipal Ticket ticket) {
        var actor=ticket.user();
        if(!PurchaseBook.member(actor))throw forbidden();
        var policy=service.policy(0);
        boolean enabled=SchoolModules.current(book.store).budgets();
        return new Board(AnnouncementRules.today().toString(),enabled&&policy.version()>0&&PurchaseBook.applicant(actor),
            enabled&&actor.has("finance"),policy,book.list(actor,false));
    }
    @PostMapping("/policy") @Transactional(isolation=Isolation.READ_COMMITTED)
    public TravelRules.Policy configure(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        return service.publish(book.store.writing(ticket.token(),true),new Fields(body));
    }
    @PostMapping @Transactional(isolation=Isolation.READ_COMMITTED)
    public Detail apply(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var actor=book.store.writing(ticket.token(),false);
        return detail(actor,service.create(actor,body));
    }
    @GetMapping("/{id}") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Detail get(@AuthenticationPrincipal Ticket ticket,@PathVariable long id){return detail(ticket.user(),id);}
    @PostMapping("/{id}/actions") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Detail action(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        var f=new Fields(body);
        boolean exclusive=Set.of("payAdvance","payBalance","returnMoney","claim").contains(f.text("action",20));
        var actor=book.store.writing(ticket.token(),exclusive);
        service.act(actor,id,f);
        return detail(actor,id);
    }
    @GetMapping("/{id}/entries.xlsx") @Transactional(isolation=Isolation.REPEATABLE_READ)
    public ResponseEntity<byte[]> export(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        var actor=book.store.writing(ticket.token(),false);
        var t=book.get(actor,id,false);
        return PaymentsApi.download(t.row().no()+"-差旅结算.xlsx","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            cash.export(t,actor));
    }
    private Detail detail(Account a,long id) {
        var t=book.get(a,id,false);
        var actions=t.actions(a);
        var s=book.store;
        List<PaymentBook.Cashier> people=t.financial(a)&&t.row().state().equals("finance")?
            book.cashiers(t).stream().map(u->new PaymentBook.Cashier(u.id(),u.name())).toList():List.of();
        var history=s.db.query("""
            SELECT u.display_name,e.action_label,e.note,e.created_at FROM campus_travel_event e
            JOIN campus_user u ON u.school_id=e.school_id AND u.id=e.actor_id
            WHERE e.school_id=1 AND e.travel_id=? ORDER BY e.version_no
            """,(r,n)->new PurchaseApi.Event(r.getString(1),r.getString(2),r.getString(3),r.getTimestamp(4).toInstant().toString()),id);
        return new Detail(t.row(),TravelCash.canExport(t,a),service.policy(t.policyVersion()),actions,people,
            s.user(t.head()).name(),s.user(t.finance()).name(),s.user(t.leader()).name(),
            t.cashier()==0?"":s.user(t.cashier()).name(),t.expense()==null?null:mapper.readValue(t.expense(),TravelRules.Expense.class),
            cash.money(t,a),cash.entries(id),history);
    }
}
