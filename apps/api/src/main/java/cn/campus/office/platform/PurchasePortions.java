package cn.campus.office.platform;

import java.util.*;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;

/** Only an exact, independently reviewed source value can be projected to its claim share. */
record PurchasePortions(String kind,long gross,long share) {
    boolean matches(String type,Long cents) {
        return kind.equals(type) && cents!=null && gross==cents && share>0 && share<gross;
    }
    // Freeze the allocation basis with the claim. Later replacement papers stay in the purchase ledger.
    static void capture(OfficeStore store,long revision,Map<String,Object> target) {
        var rows=store.db.queryForList("""
            SELECT p.purchase_no,i.invoice_no,i.amount_cents AS gross_cents,b.batch_no,b.amount_cents AS accepted_cents,
              a.amount_cents AS allocated_cents,a.applied_cents
            FROM campus_purchase_claim l JOIN campus_purchase p ON p.school_id=l.school_id AND p.id=l.purchase_id
            JOIN campus_purchase_invoice i ON i.school_id=l.school_id AND i.id=l.invoice_id
            JOIN campus_purchase_share a ON a.school_id=l.school_id AND a.purchase_id=l.purchase_id AND a.invoice_id=l.invoice_id
            JOIN campus_purchase_batch b ON b.school_id=a.school_id AND b.purchase_id=a.purchase_id AND b.id=a.batch_id
            WHERE l.school_id=1 AND l.revision_id=? ORDER BY b.id
            """,revision);
        if(rows.isEmpty()) return;
        target.put("purchaseAllocations",rows);
        target.put("purchaseCredits",store.db.queryForList("""
            SELECT r.invoice_no,LOWER(HEX(r.file_hash)) AS sha256,b.batch_no,x.amount_cents,c.reviewer_id,c.opinion,
              c.note,CAST(c.reviewed_at AS CHAR) AS reviewed_at
            FROM campus_purchase_claim l JOIN campus_purchase_credit c ON c.school_id=l.school_id AND c.invoice_id=l.invoice_id
            JOIN campus_purchase_credit_part x ON x.school_id=c.school_id AND x.credit_id=c.id
            JOIN campus_purchase_batch b ON b.school_id=x.school_id AND b.purchase_id=x.purchase_id AND b.id=x.batch_id
            JOIN campus_purchase_paper r ON r.school_id=c.school_id AND r.credit_id=c.id AND r.kind='red'
            WHERE l.school_id=1 AND l.revision_id=? AND c.state='approved' AND c.exchange=FALSE ORDER BY c.id,b.id
            """,revision));
    }

    String explanation() {
        return (kind.equals("invoice")?"蓝票原额 ":"签收原额 ")+FinanceReview.yuan(gross)+" 元，"+
            (kind.equals("invoice")?"扣除已复核红票后":"按验收批次分摊后")+"本单计入 "+FinanceReview.yuan(share)+" 元。";
    }
    static Map<Long,Map<Long,PurchasePortions>> load(NamedParameterJdbcTemplate jdbc,Collection<Long> ids) {
        var result=new HashMap<Long,Map<Long,PurchasePortions>>();
        if(ids.isEmpty()) return result;
        // Credits issued later on a returned claim must not change its historical comparison.
        jdbc.query("""
            SELECT l.revision_id,i.upload_id,i.amount_cents,c.amount_cents,b.receipt_id,b.amount_cents,
              a.amount_cents-COALESCE((SELECT SUM(x.amount_cents) FROM campus_purchase_credit_part x
               JOIN campus_purchase_credit r ON r.school_id=x.school_id AND r.id=x.credit_id
               WHERE x.school_id=a.school_id AND x.invoice_id=a.invoice_id AND x.batch_id=a.batch_id
                 AND r.state='approved' AND r.exchange=FALSE AND r.reviewed_at<=c.created_at),0)
            FROM campus_purchase_claim l JOIN campus_purchase_invoice i ON i.school_id=l.school_id AND i.id=l.invoice_id
            JOIN campus_claim_revision c ON c.school_id=l.school_id AND c.id=l.revision_id
            JOIN campus_purchase_allocation a ON a.school_id=l.school_id AND a.purchase_id=l.purchase_id AND a.invoice_id=l.invoice_id
            JOIN campus_purchase_batch b ON b.school_id=l.school_id AND b.purchase_id=l.purchase_id AND b.id=a.batch_id
            WHERE l.school_id=1 AND l.revision_id IN (:ids)
            """,Map.of("ids",ids),r->{
                var row=result.computeIfAbsent(r.getLong(1),k->new HashMap<>());
                if(r.getLong(3)>r.getLong(4)) row.put(r.getLong(2),new PurchasePortions("invoice",r.getLong(3),r.getLong(4)));
                if(r.getLong(6)>r.getLong(7) && r.getLong(7)>0)
                    row.put(r.getLong(5),new PurchasePortions("receipt",r.getLong(6),r.getLong(7)));
            });
        return result;
    }
}
