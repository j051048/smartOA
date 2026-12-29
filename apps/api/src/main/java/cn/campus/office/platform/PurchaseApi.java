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
    PurchaseApi(PurchaseBook book,PurchaseService service,PurchaseFiles files) {
        this.book=book; this.service=service; this.files=files;
    }
    record Hall(long id,String name) {}
    record Board(String today,boolean canApply,List<Hall> halls,List<PurchaseBook.Row> rows) {}
    record Batch(long id,String batchNo,String date,String items,long amountCents,String state,
                 PurchaseFiles.File receipt,Long invoiceId,boolean canAccept,PurchaseFiles.Review review) {}
    record Invoice(long id,String invoiceNo,long amountCents,List<Long> batchIds,String state,
                   PurchaseFiles.File file,PurchaseFiles.Review review,Long claimId,String claimNo,
                   String archiveNo,boolean canVerify,boolean canClaim) {}
    record Event(String actor,String action,String note,String createdAt) {}
    record Detail(@JsonUnwrapped PurchaseBook.Row row,String reason,PurchaseFiles.File contract,
                  PurchaseFiles.Review contractReview,List<String> actions,List<Batch> batches,
                  List<Invoice> invoices,List<Event> history) {}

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
        var actions=order.actions(actor);
        var batches=book.db.query("""
            SELECT b.id,b.batch_no,b.service_day,b.items,b.amount_cents,b.status,b.receipt_id,b.invoice_id,i.state,b.receipt_preview
            FROM campus_purchase_batch b LEFT JOIN campus_purchase_invoice i
              ON i.school_id=b.school_id AND i.purchase_id=b.purchase_id AND i.id=b.invoice_id
            WHERE b.school_id=1 AND b.purchase_id=? ORDER BY b.id
            """,(r,n)->{
                Long invoice=r.getObject(8,Long.class);
                String state=invoice==null?r.getString(6):switch(r.getString(9)) {
                    case "claimed","settled" -> r.getString(9);
                    default -> "matched";
                };
                return new Batch(r.getLong(1),r.getString(2),r.getString(3),r.getString(4),r.getLong(5),state,
                    files.file(r.getLong(7)),invoice,state.equals("pending") && actions.contains("accept"),
                    files.receipt(r.getLong(10),order.row().supplier(),r.getLong(5)).review());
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
                var linked=batches.stream().filter(b->Objects.equals(b.invoiceId,bill)).map(Batch::id).toList();
                return new Invoice(bill,number,amount,linked,state,visible?files.file(r.getLong(4)):null,
                    files.inspect(r.getLong(5),order.row().supplier(),amount,number,visible).review(),
                    r.getObject(7,Long.class),r.getString(8),r.getString(9),
                    state.equals("pending") && actions.contains("verify"),
                    Set.of("verified","rejected").contains(state) && actions.contains("claim"));
            },id);
        var history=book.db.query("""
            SELECT u.display_name,e.action_label,e.note,e.created_at FROM campus_purchase_event e
            JOIN campus_user u ON u.school_id=e.school_id AND u.id=e.actor_id
            WHERE e.school_id=1 AND e.purchase_id=? ORDER BY e.version_no DESC
            """,(r,n)->new Event(r.getString(1),r.getString(2),visible?r.getString(3):"",r.getTimestamp(4).toInstant().toString()),id);
        boolean contract=visible && order.contract()!=null;
        return new Detail(order.row(),order.reason(),contract?files.file(order.contract()):null,
            contract?files.inspect(order.preview(),order.row().supplier(),order.row().amountCents(),null,true).review():null,
            actions,batches,invoices,history);
    }
}
