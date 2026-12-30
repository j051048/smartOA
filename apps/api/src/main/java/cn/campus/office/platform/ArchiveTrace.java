package cn.campus.office.platform;

import java.sql.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.conflict;

/** Current settlement evidence. Bound to the exact archived revision, never the entire purchase or payment batch. */
@Service @Profile("local")
class ArchiveTrace {
    record File(long id,String name,String mediaType,String sha256) {}
    record Movement(String kind,String state,long amountCents,String date,String actor,String reference,File file) {}
    record Entry(String kind,String no,String date,String debit,String credit,long amountCents,String actor) {}
    record Trip(String no,String state,long advanceCents,long offsetCents,long supplementCents,long refundCents,
                long netPaidCents,boolean proof,List<Movement> money,List<Entry> entries) {}
    record Allocation(String batchNo,long amountCents,long appliedCents) {}
    record Portion(String batchNo,long amountCents) {}
    record Credit(long id,boolean exchange,long amountCents,String reviewedAt,String reviewer,String opinion,
                  String redNo,String replacementNo,List<Portion> parts,File red,File replacement) {}
    record Purchase(String no,String invoiceNo,long grossCents,long remainingBlueCents,boolean proof,
                    List<Allocation> allocations,List<Credit> credits) {}
    private record Invoice(long orderId,long id,String no,String invoiceNo,long gross,long original,String hash) {}
    private final OfficeStore store;
    ArchiveTrace(OfficeStore store) { this.store=store; }

    private static void check(boolean ok) {
        if(!ok) throw conflict("归档关联的收付、票据或凭证校验失败，请核对原业务台账");
    }
    private static File file(ResultSet r,int start,boolean proof) throws SQLException {
        var hash=r.getString(start+3);
        check(hash!=null && hash.equals(r.getString(start+4)) && hash.equals(r.getString(start+5)));
        return proof ? new File(r.getLong(start),r.getString(start+1),r.getString(start+2),hash) : null;
    }
    // Called only with a file selected below in the same repeatable-read transaction.
    byte[] bytes(File file) {
        byte[] raw=store.db.queryForObject("SELECT payload FROM campus_upload WHERE school_id=1 AND id=?",byte[].class,file.id);
        check(raw!=null && file.sha256.equals(ArchiveEvidence.hash(raw)) &&
            file.mediaType.equals(AttachmentsApi.mediaType(file.name,raw)));
        return raw;
    }
    Trip travel(Account actor,ArchiveEvidence.Manifest m,Map<String,Object> review) {
        var ids=store.db.queryForList("""
            SELECT t.id FROM campus_travel_claim x JOIN campus_travel t
              ON t.school_id=x.school_id AND t.id=x.travel_id AND x.revision_id=t.current_claim
            WHERE x.school_id=1 AND x.revision_id=? AND NOT t.abandoned
            """,Long.class,m.revisionId());
        if(ids.isEmpty()) { check(!review.containsKey("travel"));return null; }
        long id=ids.getFirst(),cost=((Number)m.claim().get("amountCents")).longValue();
        boolean proof=TravelBook.find(store,actor,id).filter(t->t.canSeeProof(actor)).isPresent();
        var money=store.db.query("""
            SELECT m.kind,m.state,m.amount_cents,m.bank_day,p.display_name,m.bank_ref,
              u.id,u.file_name,u.media_type,LOWER(HEX(m.file_hash)),LOWER(HEX(u.content_sha256)),SHA2(u.payload,256)
            FROM campus_travel_money m JOIN campus_user p ON p.school_id=m.school_id AND p.id=m.actor_id
            LEFT JOIN campus_upload u ON u.school_id=m.school_id AND u.id=m.upload_id AND u.owner_id=m.actor_id
            WHERE m.school_id=1 AND m.travel_id=? AND m.state<>'denied' ORDER BY m.id
            """,(r,n)->new Movement(r.getString(1),r.getString(2),r.getLong(3),r.getString(4),r.getString(5),
                proof?r.getString(6):"",file(r,7,proof)),id);
        var entries=store.db.query("""
            SELECT e.kind,e.voucher_no,e.entry_date,e.debit_code,e.credit_code,e.amount_cents,u.display_name
            FROM campus_travel_entry e JOIN campus_user u ON u.school_id=e.school_id AND u.id=e.actor_id
            WHERE e.school_id=1 AND e.travel_id=? ORDER BY e.kind
            """,(r,n)->new Entry(r.getString(1),r.getString(2),r.getString(3),r.getString(4),r.getString(5),
                r.getLong(6),r.getString(7)),id);
        return store.db.queryForObject("""
            SELECT travel_no,state,advance_cents FROM campus_travel WHERE school_id=1 AND id=?
            """,(r,n)->{
            long paid=r.getLong(3);
            var net=TravelRules.Net.of(paid,cost);
            var state=r.getString(2);
            var amounts=Map.of("advance",paid,"offset",net.offset(),"refund",net.refund(),"supplement",net.supplement());
            check(review.get("travel") instanceof Map<?,?> frozen && r.getString(1).equals(frozen.get("travel_no"))
                && frozen.get("advance_cents") instanceof Number v && v.longValue()==paid);
            long actual=0;
            for(var row:money) {
                check(amounts.get(row.kind)==row.amountCents);
                if(row.state.equals("confirmed"))actual+=row.kind.equals("refund")?-row.amountCents:row.amountCents;
            }
            check(money.stream().anyMatch(row->row.kind.equals("advance"))==(paid>0));
            if(state.equals("closed")||state.equals("posting"))check(actual==cost);
            if(state.equals("closed")) {
                check(entries.size()==amounts.values().stream().filter(value->value>0).count());
                for(var e:entries)check(amounts.get(e.kind())==e.amountCents());
            } else check(entries.isEmpty());
            return new Trip(r.getString(1),state,paid,net.offset(),net.supplement(),net.refund(),actual,proof,money,entries);
        },id);
    }

    // Both projections are ordered by the same stable primary keys. JSON integer types vary with cents.
    static boolean matchesRows(Object frozen,Object current,String... keys) {
        if(!(frozen instanceof List<?> old) || !(current instanceof List<?> rows) || old.size()!=rows.size())return false;
        for(int i=0;i<rows.size();i++) {
            if(!(old.get(i) instanceof Map<?,?> a) || !(rows.get(i) instanceof Map<?,?> b))return false;
            for(String key:keys)
                if(a.get(key)==null || !a.get(key).toString().equals(Objects.toString(b.get(key),null)))return false;
        }
        return true;
    }
    Purchase purchase(Account actor,ArchiveEvidence.Manifest m,Map<String,Object> review) {
        var invoices=store.db.query("""
            SELECT p.id,i.id,p.purchase_no,i.invoice_no,i.amount_cents,i.upload_id,LOWER(HEX(i.file_hash))
            FROM campus_purchase_claim l JOIN campus_purchase p ON p.school_id=l.school_id AND p.id=l.purchase_id
            JOIN campus_purchase_invoice i ON i.school_id=l.school_id AND i.purchase_id=p.id AND i.id=l.invoice_id
              AND i.current_claim=l.revision_id
            WHERE l.school_id=1 AND l.revision_id=?
            """,(r,n)->new Invoice(r.getLong(1),r.getLong(2),r.getString(3),r.getString(4),r.getLong(5),
                r.getLong(6),r.getString(7)),m.revisionId());
        if(invoices.isEmpty()) { check(!review.containsKey("purchaseAllocations"));return null; }
        var inv=invoices.getFirst();
        check(m.parts().stream().anyMatch(p->p.kind().equals("original") && p.attachmentId()==inv.original && p.sha256().equals(inv.hash)));
        // Pre-allocation archives have no frozen batch projection. Keep their original evidence readable.
        if(review.containsKey("purchaseAllocations")) {
            var current=new HashMap<String,Object>();
            PurchasePortions.capture(store,m.revisionId(),current);
            check(matchesRows(review.get("purchaseAllocations"),current.get("purchaseAllocations"),
                "purchase_no","invoice_no","gross_cents","batch_no","accepted_cents","allocated_cents","applied_cents"));
            check(matchesRows(review.get("purchaseCredits"),current.get("purchaseCredits"),
                "invoice_no","sha256","batch_no","amount_cents","reviewer_id","opinion","note"));
        }
        boolean proof=PurchaseBook.find(store.db,actor,inv.orderId).filter(e->e.privateFiles(actor)).isPresent();
        var allocations=store.db.query("""
            SELECT b.batch_no,s.amount_cents,s.applied_cents FROM campus_purchase_share s
            JOIN campus_purchase_batch b ON b.school_id=s.school_id AND b.purchase_id=s.purchase_id AND b.id=s.batch_id
            WHERE s.school_id=1 AND s.purchase_id=? AND s.invoice_id=? AND s.remaining_cents>=0 AND b.status='accepted' ORDER BY b.id
            """,(r,n)->new Allocation(r.getString(1),r.getLong(2),r.getLong(3)),inv.orderId,inv.id);
        var portions=new HashMap<Long,List<Portion>>();
        store.db.query("""
            SELECT x.credit_id,b.batch_no,x.amount_cents FROM campus_purchase_credit_part x
            JOIN campus_purchase_batch b ON b.school_id=x.school_id AND b.purchase_id=x.purchase_id AND b.id=x.batch_id
            WHERE x.school_id=1 AND x.purchase_id=? AND x.invoice_id=? ORDER BY b.id
            """,r->{ portions.computeIfAbsent(r.getLong(1),k->new ArrayList<>()).add(new Portion(r.getString(2),r.getLong(3))); },
            inv.orderId,inv.id);
        var credits=store.db.query("""
            SELECT c.id,c.exchange,c.amount_cents,c.reviewed_at,a.display_name,c.opinion,r.invoice_no,b.invoice_no,
                u.id,u.file_name,u.media_type,LOWER(HEX(r.file_hash)),LOWER(HEX(u.content_sha256)),SHA2(u.payload,256),
                v.id,v.file_name,v.media_type,LOWER(HEX(b.file_hash)),LOWER(HEX(v.content_sha256)),SHA2(v.payload,256)
            FROM campus_purchase_credit c JOIN campus_user a ON a.school_id=c.school_id AND a.id=c.reviewer_id
            JOIN campus_purchase p ON p.school_id=c.school_id AND p.id=c.purchase_id
            LEFT JOIN campus_purchase_paper r ON r.school_id=c.school_id AND r.invoice_id=c.invoice_id AND r.credit_id=c.id
                AND r.kind='red' AND r.active=1
            LEFT JOIN campus_upload u ON u.school_id=r.school_id AND u.id=r.upload_id AND u.owner_id=p.owner_id
            LEFT JOIN campus_purchase_paper b ON b.school_id=c.school_id AND b.invoice_id=c.invoice_id AND b.credit_id=c.id
                AND b.kind='replacement' AND b.active=1
            LEFT JOIN campus_upload v ON v.school_id=b.school_id AND v.id=b.upload_id AND v.owner_id=p.owner_id
            WHERE c.school_id=1 AND c.purchase_id=? AND c.invoice_id=? AND c.state='approved' ORDER BY c.id
            """,(r,n)->{
                boolean swap=r.getBoolean(2);
                var parts=portions.getOrDefault(r.getLong(1),List.of());
                check(parts.stream().mapToLong(Portion::amountCents).sum()==r.getLong(3) && swap==(r.getString(8)!=null));
                return new Credit(r.getLong(1),swap,r.getLong(3),r.getTimestamp(4).toInstant().toString(),r.getString(5),
                    proof?r.getString(6):"",proof?r.getString(7):"",proof&&swap?r.getString(8):"",parts,
                    file(r,9,proof),swap?file(r,15,proof):null);
            },inv.orderId,inv.id);
        long cost=((Number)m.claim().get("amountCents")).longValue();
        long remaining=inv.gross-credits.stream().mapToLong(Credit::amountCents).sum();
        check(remaining>=0 && remaining+credits.stream().filter(Credit::exchange).mapToLong(Credit::amountCents).sum()==cost);
        check(allocations.stream().mapToLong(Allocation::amountCents).sum()==inv.gross &&
              allocations.stream().mapToLong(Allocation::appliedCents).sum()==cost);
        return new Purchase(inv.no,inv.invoiceNo,inv.gross,remaining,proof,allocations,credits);
    }
}
