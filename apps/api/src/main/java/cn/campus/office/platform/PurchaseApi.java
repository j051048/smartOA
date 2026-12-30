package cn.campus.office.platform;

import java.util.*;
import com.fasterxml.jackson.annotation.JsonUnwrapped;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;

@RestController @Profile("local")
@RequestMapping("/api/v1/purchases")
class PurchaseApi {
    private final PurchaseBook book;
    private final PurchaseService service;
    private final PurchaseFiles files;
    private final PurchaseStock stock;
    private final PurchaseMatching matching;
    PurchaseApi(PurchaseBook book,PurchaseService service,PurchaseFiles files,PurchaseStock stock,PurchaseMatching matching) {
        this.stock=stock; this.matching=matching;
        this.book=book; this.service=service; this.files=files;
    }
    record Hall(long id,String name) {}
    record Board(String today,boolean canApply,List<Hall> halls,List<PurchaseBook.Row> rows) {}
    record Batch(long id,String batchNo,String date,String items,long amountCents,String state,
                 PurchaseFiles.File receipt,Long invoiceId,boolean canAccept,PurchaseFiles.Review review,
                 long availableCents,long settledCents,boolean canStockIn) {}
    record Invoice(long id,String invoiceNo,long amountCents,List<Long> batchIds,String state,
                   PurchaseFiles.File file,PurchaseFiles.Review review,Long claimId,String claimNo,
                   String archiveNo,boolean canVerify,boolean canClaim,boolean canRed,long netCents,
                   List<PurchaseMatching.Allocation> allocations,List<PurchaseMatching.Credit> credits) {}
    record Event(String actor,String action,String note,String createdAt) {}
    record Detail(@JsonUnwrapped PurchaseBook.Row row,String reason,PurchaseFiles.File contract,
                  PurchaseFiles.Review contractReview,List<String> actions,List<Batch> batches,
                  List<Invoice> invoices,List<Event> history,List<PurchaseStock.Stock> stocks,List<PurchaseStock.Movement> movements) {}

    @GetMapping("/stock") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public PurchaseStock.Board stock(@AuthenticationPrincipal Ticket t) { return stock.list(t.user()); }

    @GetMapping @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Board list(@AuthenticationPrincipal Ticket t) {
        var actor=t.user();
        if(!PurchaseBook.member(actor)) throw OfficeError.forbidden();
        var modules=SchoolModules.current(book.store);
        var halls=book.db.query("SELECT id,name FROM campus_food_hall WHERE school_id=1 ORDER BY id",
            (r,n)->new Hall(r.getLong(1),r.getString(2)));
        return new Board(AnnouncementRules.today().toString(),modules.purchases() && PurchaseBook.applicant(actor),modules.food()?halls:List.of(),book.list(actor,false));
    }

    @GetMapping("/{id}") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Detail detail(@AuthenticationPrincipal Ticket t,@PathVariable long id) { return read(t.user(),id); }

    @PostMapping @Transactional(isolation=Isolation.READ_COMMITTED)
    public Detail create(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body) {
        var actor=book.store.writing(t.token(),false);
        var modules=SchoolModules.current(book.store);
        modules.require("purchases");
        if(body.get("hallId")!=null) modules.require("food");
        return read(actor,service.create(actor,body));
    }

    @PostMapping("/{id}/actions") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Detail act(@AuthenticationPrincipal Ticket t,@PathVariable long id,@RequestBody Map<String,Object> body) {
        var actor=book.store.writing(t.token(),false);
        service.act(actor,id,body);
        return read(actor,id);
    }

    private Detail read(Account actor,long id) {
        var order=book.get(actor,id,false);
        boolean visible=order.privateFiles(actor);
        var actions=book.actions(order,actor);
        var shares=matching.shares(id);
        var credits=matching.details(order,actor);
        var ledger=stock.ledger(List.of(order));
        var batches=book.db.query("""
            SELECT b.id,b.batch_no,b.service_day,b.items,b.amount_cents,b.status,b.receipt_id,b.receipt_preview
            FROM campus_purchase_batch b WHERE b.school_id=1 AND b.purchase_id=? ORDER BY b.id
            """,(r,n)->{
                long batch=r.getLong(1),total=r.getLong(5);
                var linked=shares.stream().filter(s->s.batchId()==batch && !s.state().equals("returned") && s.applied()>0).toList();
                String state=r.getString(6);
                boolean accepted=state.equals("accepted");
                long available=accepted?PurchaseMatching.available(total,linked):0;
                long settled=linked.stream().filter(s->s.state().equals("settled")).mapToLong(PurchaseMatching.Share::applied).sum();
                Long invoice=linked.size()==1 && available==0?linked.getFirst().invoiceId():null;
                if(accepted && available==0) state=settled==total?"settled":
                    linked.stream().anyMatch(s->s.state().equals("claimed"))?"claimed":"matched";
                return new Batch(batch,r.getString(2),r.getString(3),r.getString(4),total,state,
                    files.file(r.getLong(7)),invoice,state.equals("pending") && actions.contains("accept"),
                    files.receipt(r.getLong(8),order.row().supplier(),total).review(),available,settled,
                    accepted && actions.contains("stockIn") && ledger.stocks().stream().noneMatch(s->s.batchId()==batch));
            },id);
        var invoices=book.db.query("""
            SELECT i.id,i.invoice_no,i.amount_cents,i.upload_id,i.preview_id,i.state,i.current_claim,
              COALESCE(c.claim_no,''),COALESCE(ar.archive_no,'')
            FROM campus_purchase_invoice i LEFT JOIN campus_claim_revision c
              ON c.school_id=i.school_id AND c.id=i.current_claim
            LEFT JOIN campus_archive ar ON ar.school_id=i.school_id AND ar.revision_id=i.current_claim
            WHERE i.school_id=1 AND i.purchase_id=? ORDER BY i.id
            """,(r,n)->{
                long bill=r.getLong(1),amount=r.getLong(3);
                String number=r.getString(2),state=r.getString(6);
                var parts=shares.stream().filter(s->s.invoiceId()==bill).toList();
                long net=parts.stream().mapToLong(PurchaseMatching.Share::applied).sum();
                var linked=parts.stream().filter(s->s.applied()>0).map(PurchaseMatching.Share::batchId).toList();
                var allocations=parts.stream().filter(s->s.remaining()>0)
                    .map(s->new PurchaseMatching.Allocation(s.batchId(),s.remaining())).toList();
                var adjustments=credits.getOrDefault(bill,List.of());
                boolean frozen=adjustments.stream().anyMatch(c->c.state().equals("pending"));
                if(!state.equals("returned") && net==0) state="reversed";
                return new Invoice(bill,number,amount,linked,state,visible?files.file(r.getLong(4)):null,
                    files.inspect(r.getLong(5),order.row().supplier(),amount,number,visible).review(),
                    r.getObject(7,Long.class),r.getString(8),r.getString(9),
                    state.equals("pending") && actions.contains("verify"),
                    !frozen && Set.of("verified","rejected").contains(state) && actions.contains("claim"),
                    !frozen && !allocations.isEmpty() && Set.of("verified","rejected","settled").contains(state)
                        && actions.contains("red"),state.equals("returned")?0:net,allocations,adjustments);
            },id);
        var history=book.db.query("""
            SELECT u.display_name,e.action_label,e.note,e.created_at FROM campus_purchase_event e
            JOIN campus_user u ON u.school_id=e.school_id AND u.id=e.actor_id
            WHERE e.school_id=1 AND e.purchase_id=? ORDER BY e.version_no DESC
            """,(r,n)->new Event(r.getString(1),r.getString(2),visible?r.getString(3):"",r.getTimestamp(4).toInstant().toString()),id);
        boolean contract=visible && order.contract()!=null;
        return new Detail(order.row(),order.reason(),contract?files.file(order.contract()):null,
            contract?files.inspect(order.preview(),order.row().supplier(),order.row().amountCents(),null,true).review():null,
            actions,batches,invoices,history,ledger.stocks(),ledger.movements());
    }
}
