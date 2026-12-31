package cn.campus.office.platform;

import java.sql.*;
import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

/** Batch membership is frozen. Delegation is resolved at the time of the decision. */
@Service @Profile("local")
class PaymentBook {
    final OfficeStore store;
    PaymentBook(OfficeStore store) { this.store=store; }

    record Cashier(long id,String name) {}
    record Event(long batchId,Long itemId,String actorName,String action,String note,String createdAt) {}
    record Voucher(long id,long itemId,String voucherNo,String entryDate,int direction,long amountCents,String debitCode,
                   String creditCode,String summary,String actorName,String originalNo) {}
    record Item(long id,long revisionId,String claimNo,String archiveNo,String title,String submitterName,long amountCents,
                String state,int version,String bankRef,String paidOn,String receiptName,String reverseReason,String reverseOn,
                String reverseRef,boolean canPay,boolean canUpload,boolean canPost,boolean canReverse,boolean canReview,boolean canDownload) {}
    record Batch(long id,String batchNo,long unitId,String unitName,String creatorName,long cashierId,String cashierName,
                 String approverName,String decisionName,long totalCents,String state,int version,String note,String opinion,
                 String createdAt,boolean canApprove,List<Item> items,String mode,boolean automatic) {}
    record Center(List<Cashier> cashiers,List<PaymentLedger.Claim> claims,List<Batch> batches,List<Voucher> vouchers,List<Event> events,Long defaultCashierId) {}

    // Only public projections are serialized. In particular the original cashier, applicant and
    // principal cannot be replaced by identities supplied in a payment request.
    record Line(Item item,long applicant,long originalId,String entryDate,long author) {}
    record Group(Batch batch,long maker,long principal,long decision,long reviewer,List<Line> lines) {
        Line line(long id) { return lines.stream().filter(l->l.item.id==id).findFirst().orElseThrow(OfficeError::missing); }
        boolean visible(Account actor) {
            long me=actor.id();
            return actor.has("finance") || (actor.has("school_leader") &&
                (principal==me || decision==me || (reviewer==me && (batch.state.equals("pending") ||
                    lines.stream().anyMatch(l->l.item.state.equals("reversing"))))));
        }
    }

    static void checkDirectory(OfficeStore store,Account user) {
        if((!user.enabled() || !user.has("finance")) && store.count("""
            SELECT COUNT(*) FROM campus_pay_batch b JOIN campus_pay_item i ON i.school_id=b.school_id AND i.batch_id=b.id
            WHERE b.school_id=1 AND b.cashier_id=? AND i.state IN ('pending','ready','paid','reversing')
            """,user.id())>0) throw conflict("该出纳有在途付款，请先办结付款、入账或冲正");
        if((!user.enabled() || !user.has("school_leader")) && store.count("""
            SELECT COUNT(*) FROM campus_pay_batch b JOIN campus_pay_item i ON i.school_id=b.school_id AND i.batch_id=b.id
            WHERE b.school_id=1 AND b.approver_id=? AND i.state IN ('pending','ready','paid','reversing')
            """,user.id())>0) throw conflict("该校领导有尚未办结的付款批次");
    }

    private static final String BATCHES="""
        SELECT b.*,pd.batch_id IS NOT NULL dispatched,u.name unit_name,m.display_name maker,c.display_name cashier,a.display_name principal,
               decider.display_name decision,d.agent_id,agent.display_name proxy,
               c.enabled AND EXISTS (SELECT 1 FROM campus_role_grant g WHERE g.school_id=b.school_id
                  AND g.user_id=c.id AND g.role_code='finance') cashier_active,
               a.enabled AND EXISTS (SELECT 1 FROM campus_role_grant g WHERE g.school_id=b.school_id
                  AND g.user_id=a.id AND g.role_code='school_leader') principal_active,
               r.principal_id replacement,nextlead.display_name new_leader
        FROM campus_pay_batch b
        LEFT JOIN campus_pay_dispatch pd ON pd.school_id=b.school_id AND pd.batch_id=b.id
        JOIN campus_org_unit u ON u.school_id=b.school_id AND u.id=b.unit_id
        JOIN campus_user m ON m.school_id=b.school_id AND m.id=b.creator_id
        JOIN campus_user c ON c.school_id=b.school_id AND c.id=b.cashier_id
        JOIN campus_user a ON a.school_id=b.school_id AND a.id=b.approver_id
        LEFT JOIN campus_user decider ON decider.school_id=b.school_id AND decider.id=b.decision_by
        LEFT JOIN campus_flow_route r ON r.school_id=b.school_id AND r.unit_id=b.unit_id
        LEFT JOIN campus_user nextlead ON nextlead.school_id=b.school_id AND nextlead.id=r.principal_id
        LEFT JOIN campus_flow_active d ON d.school_id=b.school_id AND d.unit_id=b.unit_id AND d.stage=4
           AND d.user_id=b.approver_id AND d.agent_id NOT IN (b.creator_id,b.cashier_id)
           AND NOT EXISTS (SELECT 1 FROM campus_pay_item pi JOIN campus_claim_revision rev
                ON rev.school_id=pi.school_id AND rev.id=pi.revision_id
                WHERE pi.school_id=b.school_id AND pi.batch_id=b.id
                AND (rev.submitter_id=d.agent_id OR (pi.state='reversing' AND (pi.reverse_by=d.agent_id OR EXISTS (
                    SELECT 1 FROM campus_pay_voucher pv WHERE pv.school_id=pi.school_id AND pv.item_id=pi.id
                    AND pv.direction=1 AND pv.actor_id=d.agent_id)))))
        LEFT JOIN campus_user agent ON agent.school_id=b.school_id AND agent.id=d.agent_id
        WHERE b.school_id=1
        """;
    private static final String ITEMS="""
        SELECT i.*,r.claim_no,r.submitter_id,a.archive_no,s.title,s.submitter_name,t.file_name,
            p.bank_ref,x.bank_ref reverse_ref,v.id original_id,v.entry_date,v.actor_id author
        FROM campus_pay_item i JOIN campus_claim_revision r ON r.school_id=i.school_id AND r.id=i.revision_id
        JOIN campus_archive a ON a.school_id=i.school_id AND a.revision_id=i.revision_id
        JOIN campus_submission s ON s.school_id=i.school_id AND s.revision_id=i.revision_id
        LEFT JOIN campus_pay_receipt t ON t.school_id=i.school_id AND t.item_id=i.id
        LEFT JOIN campus_pay_reference p ON p.school_id=i.school_id AND p.item_id=i.id AND p.kind='payment'
        LEFT JOIN campus_pay_reference x ON x.school_id=i.school_id AND x.item_id=i.id AND x.kind='reversal'
        LEFT JOIN campus_pay_voucher v ON v.school_id=i.school_id AND v.item_id=i.id AND v.direction=1
        WHERE i.school_id=1
        """;
    private static String text(ResultSet r,String key) throws SQLException { return Objects.toString(r.getString(key),""); }
    private record Header(long id,String no,long unit,String unitName,long maker,String creator,long cashier,String cashierName,
                          long principal,long reviewer,String approverName,long decision,String decisionName,long total,String state,
                          int version,String note,String opinion,String time,boolean cashierActive,boolean dispatched) {
        Header(ResultSet r) throws SQLException {
            this(r.getLong("id"),r.getString("batch_no"),r.getLong("unit_id"),r.getString("unit_name"),
                r.getLong("creator_id"),r.getString("maker"),r.getLong("cashier_id"),r.getString("cashier"),
                r.getLong("approver_id"),!r.getBoolean("principal_active")?r.getLong("replacement"):
                    r.getLong("agent_id")!=0?r.getLong("agent_id"):r.getLong("approver_id"),
                !r.getBoolean("principal_active")?text(r,"new_leader"):r.getLong("agent_id")!=0?
                    r.getString("proxy")+"（代理 "+r.getString("principal")+"）":r.getString("principal"),
                r.getLong("decision_by"),text(r,"decision"),r.getLong("total_cents"),r.getString("state"),
                r.getInt("version_no"),r.getString("note"),text(r,"opinion"),r.getTimestamp("created_at").toInstant().toString(),
                r.getBoolean("cashier_active"),r.getBoolean("dispatched"));
        }
        boolean reviews(Account a) {
            return a.has("school_leader") && reviewer==a.id() && reviewer!=cashier && reviewer!=maker;
        }
        Line line(ResultSet r,Account actor) throws SQLException {
            String stage=r.getString("state"),receipt=text(r,"file_name");
            long me=actor.id(),applicant=r.getLong("submitter_id");
            boolean finance=actor.has("finance") && me!=applicant && me!=decision && me!=principal;
            boolean pays=finance && me==cashier && state.equals("approved");
            boolean substitute=!cashierActive && finance && me!=r.getLong("author");
            boolean paid=stage.equals("paid");
            return new Line(new Item(r.getLong("id"),r.getLong("revision_id"),r.getString("claim_no"),
                r.getString("archive_no"),r.getString("title"),r.getString("submitter_name"),r.getLong("amount_cents"),
                stage,r.getInt("version_no"),text(r,"bank_ref"),text(r,"paid_on"),receipt,text(r,"reverse_reason"),
                text(r,"reverse_on"),text(r,"reverse_ref"),pays && stage.equals("ready"),pays && paid && receipt.isEmpty(),
                finance && me!=cashier && paid && !receipt.isEmpty(),
                (pays || substitute) && (paid || stage.equals("posted")) && reviewer!=0 && reviewer!=me,
                reviews(actor) && me!=applicant && me!=r.getLong("author") && me!=r.getLong("reverse_by") && stage.equals("reversing"),!receipt.isEmpty()),
                applicant,r.getLong("original_id"),text(r,"entry_date"),r.getLong("author"));
        }
        Group group(Account actor,List<Line> lines) {
            var batch=new Batch(id,no,unit,unitName,creator,cashier,cashierName,approverName,decisionName,total,state,
                version,note,opinion,time,reviews(actor) && state.equals("pending"),lines.stream().map(Line::item).toList(),
                dispatched?"simple":"strict",dispatched);
            return new Group(batch,maker,principal,decision,reviewer,lines);
        }
    }

    private List<Group> groups(Account actor,Long id) {
        Object[] args=id==null?new Object[0]:new Object[]{id};
        var headers=new LinkedHashMap<Long,Header>();
        store.db.query(BATCHES+(id==null?"":" AND b.id=?")+" ORDER BY b.id DESC",
            (ResultSet r)->{ var h=new Header(r); headers.put(h.id,h); },args);
        var lines=new HashMap<Long,List<Line>>();
        store.db.query(ITEMS+(id==null?"":" AND i.batch_id=?")+" ORDER BY i.id",(ResultSet r)->{
            long batch=r.getLong("batch_id");
            lines.computeIfAbsent(batch,k->new ArrayList<>()).add(headers.get(batch).line(r,actor));
        },args);
        return headers.values().stream().map(h->h.group(actor,lines.getOrDefault(h.id,List.of()))).toList();
    }

    Group group(Account actor,long id) {
        return groups(actor,id).stream().findFirst().orElseThrow(OfficeError::missing);
    }

    List<Voucher> vouchers(Long revisionId) {
        return store.db.query("""
            SELECT v.*,u.display_name,o.voucher_no original_no FROM campus_pay_voucher v
            JOIN campus_user u ON u.school_id=v.school_id AND u.id=v.actor_id
            JOIN campus_pay_item i ON i.school_id=v.school_id AND i.id=v.item_id
            LEFT JOIN campus_pay_voucher o ON o.school_id=v.school_id AND o.id=v.original_id AND o.item_id=i.id
            WHERE v.school_id=1 AND (? IS NULL OR i.revision_id=?) ORDER BY v.id DESC
            """,(r,n)->new Voucher(r.getLong("id"),r.getLong("item_id"),r.getString("voucher_no"),r.getString("entry_date"),
                r.getInt("direction"),r.getLong("amount_cents"),r.getString("debit_code"),r.getString("credit_code"),
                r.getString("summary"),r.getString("display_name"),text(r,"original_no")),revisionId,revisionId);
    }
    Center center(Account actor) {
        boolean finance=actor.has("finance");
        var visible=new LinkedHashMap<Long,Batch>();
        for(var g:groups(actor,null)) if(g.visible(actor)) visible.put(g.batch.id,g.batch);
        var cashiers=finance?store.approvers().stream().filter(a->a.id()!=actor.id() && Routing.qualified(a,2,0))
            .map(a->new Cashier(a.id(),a.name())).toList():List.<Cashier>of();
        List<Voucher> vouchers=finance?vouchers(null):List.of();
        var events=store.db.query("""
            SELECT e.batch_id,e.item_id,u.display_name,e.action,e.note,e.created_at FROM campus_pay_event e
            JOIN campus_user u ON u.school_id=e.school_id AND u.id=e.actor_id
            WHERE e.school_id=1 ORDER BY e.id DESC
            """,(r,n)->new Event(r.getLong(1),r.getObject(2,Long.class),r.getString(3),r.getString(4),r.getString(5),
                r.getTimestamp(6).toInstant().toString())).stream().filter(e->visible.containsKey(e.batchId)).toList();
        return new Center(cashiers,finance?PaymentLedger.claims(store,List.of()):List.of(),List.copyOf(visible.values()),vouchers,events,
            finance?PaymentPolicyApi.current(store).cashierId():null);
    }
}
