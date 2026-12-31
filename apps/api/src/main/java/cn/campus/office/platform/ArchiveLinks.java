package cn.campus.office.platform;

import java.util.List;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;

/** Read separately from the approval snapshot. Never select another payee in the same batch. */
@Service @Profile("local")
class ArchiveLinks {
    record Payment(long itemId,String batchNo,String state,long amountCents,String paidOn,String bankRef,
                   String reverseOn,String reverseReason,String reverseRef,String cashier,String approver,
                   boolean hasReceipt,String receiptName,String receiptSha256,List<PaymentBook.Voucher> vouchers,
                   List<PaymentBook.Event> events) {}
    record Check(String title,String actor,String decision,String note,String createdAt) {}
    record Appendix(long revisionId,String manifestSha256,String asOf,List<Payment> payments,List<Check> followups,
                    ArchiveTrace.Trip travel,ArchiveTrace.Purchase purchase) {}
    private final OfficeStore store;
    private final PaymentBook book;
    private final ArchiveTrace trace;
    ArchiveLinks(OfficeStore store,PaymentBook book,ArchiveTrace trace) { this.store=store; this.book=book; this.trace=trace; }

    Appendix read(ArchiveEvidence.Seal seal,OfficeStore.Account actor,java.util.Map<String,Object> reviews) {
        var m=seal.manifest();
        var vouchers=book.vouchers(m.revisionId());
        var events=store.db.query("""
            SELECT e.batch_id,e.item_id,u.display_name,e.action,e.note,e.created_at FROM campus_pay_event e
            JOIN campus_pay_item i ON i.school_id=e.school_id AND i.id=e.item_id AND i.batch_id=e.batch_id
            JOIN campus_user u ON e.school_id=u.school_id AND u.id=e.actor_id
            WHERE e.school_id=1 AND i.revision_id=? ORDER BY e.id
            """,(r,n)->new PaymentBook.Event(r.getLong(1),r.getLong(2),r.getString(3),r.getString(4),r.getString(5),
                r.getTimestamp(6).toInstant().toString()),m.revisionId());
        var payments=store.db.query("""
            SELECT i.id,b.batch_no,i.state,i.amount_cents,i.paid_on,p.bank_ref,i.reverse_on,i.reverse_reason,x.bank_ref,
                u.display_name,IF(pd.batch_id IS NULL,d.display_name,CONCAT(d.display_name,'（报账签署，免二审，付款设置 V',pd.policy_version,'）')),t.item_id,t.file_name,LOWER(HEX(t.content_sha256)),SHA2(t.payload,256)
            FROM campus_pay_item i JOIN campus_pay_batch b ON b.school_id=i.school_id AND b.id=i.batch_id
            JOIN campus_user u ON u.school_id=b.school_id AND u.id=b.cashier_id
            LEFT JOIN campus_user d ON d.school_id=b.school_id AND d.id=b.decision_by
            LEFT JOIN campus_pay_dispatch pd ON pd.school_id=b.school_id AND pd.batch_id=b.id
            LEFT JOIN campus_pay_reference p ON p.school_id=i.school_id AND p.item_id=i.id AND p.kind='payment'
            LEFT JOIN campus_pay_reference x ON x.school_id=i.school_id AND x.item_id=i.id AND x.kind='reversal'
            LEFT JOIN campus_pay_receipt t ON t.school_id=i.school_id AND t.item_id=i.id
            WHERE i.school_id=1 AND i.revision_id=? ORDER BY i.id
            """,(r,n)->{
                long id=r.getLong(1);
                boolean receipt=r.getObject(12)!=null;
                if(receipt && !r.getString(14).equals(r.getString(15))) throw OfficeError.conflict("银行回单校验失败，请核查付款记录");
                return new Payment(id,r.getString(2),r.getString(3),r.getLong(4),text(r,5),text(r,6),text(r,7),
                    text(r,8),text(r,9),text(r,10),text(r,11),receipt,text(r,13),text(r,14),
                    vouchers.stream().filter(v->v.itemId()==id).toList(),events.stream().filter(e->e.itemId()==id).toList());
            },m.revisionId());
        var checks=store.db.query("""
            SELECT JSON_UNQUOTE(JSON_EXTRACT(snapshot_json,'$.item.title')),actor_name,decision,note,
                DATE_FORMAT(CONVERT_TZ(created_at,'+00:00','+08:00'),'%Y-%m-%d %H:%i:%s'),item_key
            FROM campus_finance_check WHERE school_id=1 AND revision_id=? AND id>? ORDER BY id
            """,(r,n)->new Check(java.util.Objects.toString(r.getString(1),r.getString(6)),r.getString(2),
                r.getString(3),r.getString(4),text(r,5)),m.revisionId(),m.lastCheck());
        String asOf=store.db.queryForObject("SELECT DATE_FORMAT(UTC_TIMESTAMP()+INTERVAL 8 HOUR,'%Y-%m-%d %H:%i:%s')",String.class);
        var trip=trace.travel(actor,m,reviews);
        var purchase=trace.purchase(actor,m,reviews);
        if(trip!=null && (!payments.isEmpty() || purchase!=null)) throw OfficeError.conflict("差旅存在重复结算来源");
        // Reuse the payment ledger's original/red voucher, transfer and reversal pairing checks.
        if(!payments.isEmpty()) {
            var rows=PaymentLedger.claims(store,List.of(m.revisionId()));
            if(rows.size()!=1 || rows.getFirst().status().equals("mismatch")
                || rows.getFirst().amountCents()!=((Number)m.claim().get("amountCents")).longValue()
                || payments.stream().anyMatch(p->p.state.equals("reversed") && p.reverseReason.isBlank()))
                throw OfficeError.conflict("付款、冲正流水或凭证配对异常，请核对四方对账");
        }
        return new Appendix(m.revisionId(),seal.sha256(),asOf,payments,checks,trip,purchase);
    }

    byte[] bytes(ArchiveTrace.File file) { return trace.bytes(file); }

    private static String text(java.sql.ResultSet r,int col) throws java.sql.SQLException {
        return java.util.Objects.toString(r.getString(col),"");
    }
    byte[] receipt(long revisionId,Payment p) {
        var bytes=store.db.queryForObject("""
            SELECT t.payload FROM campus_pay_receipt t JOIN campus_pay_item i ON i.school_id=t.school_id AND i.id=t.item_id
            WHERE t.school_id=1 AND t.item_id=? AND i.revision_id=?
            """,byte[].class,p.itemId(),revisionId);
        if(bytes==null || !ArchiveEvidence.hash(bytes).equals(p.receiptSha256())) throw new ArchiveEvidence.Damaged();
        return bytes;
    }
}
