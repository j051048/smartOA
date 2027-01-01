package cn.campus.office.platform;

import java.util.*;
import java.sql.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

/** Shared access checks for the workbench, detail, downloads and delayed messages. */
@Service @Profile("local")
class PurchaseBook {
    final OfficeStore store;
    final JdbcTemplate db;
    private final WxInbox inbox;
    PurchaseBook(OfficeStore store,WxInbox inbox) { this.store=store; db=store.db; this.inbox=inbox; }

    record Row(long id,String no,String title,String supplier,String person,String unit,int version,String state,
               Long hallId,String hall,int budgetYear,String projectCode,String projectName,long amountCents,long heldCents,
               long acceptedCents,long claimingCents,long spentCents,boolean warning,boolean mine,boolean todo,String task,String createdAt) {}
    record Entry(Row row,long owner,long unit,long approver,long reviewer,boolean receiver,long edition,
                 String reason,Long contract,Long preview,long pending,boolean ready,boolean verify,boolean claim) {
        boolean visible(Account a) {
            return member(a) && (row.mine || a.id()==approver && a.eligible(1,unit) ||
                finance(a) || receiver && Set.of("active","closed").contains(row.state));
        }
        boolean finance(Account a) { return a.id()==reviewer && a.has("finance") && a.id()!=owner; }
        boolean privateFiles(Account a) { return row.mine || finance(a); }
        Budgets.Choice choice() { return new Budgets.Choice(row.budgetYear,(int)edition,row.projectCode); }
        List<String> actions(Account a) {
            var actions=new ArrayList<String>();
            if(!visible(a)) return actions;
            if(row.mine && row.acceptedCents==0 && Set.of("pending","contract","review","active").contains(row.state))
                actions.add("cancel");
            switch(row.state) {
                case "pending" -> { if(a.id()==approver && a.eligible(1,unit)) actions.addAll(List.of("approve","reject")); }
                case "contract" -> { if(row.mine) actions.add("contract"); }
                case "review" -> { if(finance(a)) actions.addAll(List.of("pass","return")); }
                case "active" -> {
                    if(receiver && pending>0) actions.addAll(List.of("accept","refuse"));
                    if(finance(a) && verify) actions.addAll(List.of("verify","deny"));
                    if(row.mine) {
                        if(row.amountCents>row.acceptedCents+pending) actions.add("deliver");
                        if(ready) actions.add("invoice");
                        if(claim) actions.add("claim");
                        if(pending==0 && row.spentCents>0 && row.spentCents==row.acceptedCents) actions.add("close");
                    }
                }
            }
            return actions;
        }
    }
    static boolean member(Account actor) { return FoodFlow.member(actor); }
    static boolean applicant(Account actor) { return member(actor) && actor.has("teacher") && !actor.has("administrator"); }
    private static final String SELECT="""
        SELECT p.*,
          EXISTS(SELECT 1 FROM campus_food_effective d WHERE d.school_id=p.school_id AND d.hall_id=p.hall_id
              AND d.duty='fix' AND d.user_id=?) receiver,
          COALESCE((SELECT SUM(amount_cents) FROM campus_purchase_batch b WHERE b.school_id=p.school_id
              AND b.purchase_id=p.id AND b.status='pending'),0) pending_amount,
          EXISTS(SELECT 1 FROM campus_purchase_batch b WHERE b.school_id=p.school_id AND b.purchase_id=p.id
              AND b.status='accepted' AND b.amount_cents>COALESCE((SELECT SUM(s.applied_cents) FROM campus_purchase_share s
                WHERE s.school_id=b.school_id AND s.batch_id=b.id AND s.state<>'returned'),0)) ready,
          EXISTS(SELECT 1 FROM campus_purchase_credit c WHERE c.school_id=p.school_id AND c.purchase_id=p.id
              AND c.state='pending') review_credit,
          EXISTS(SELECT 1 FROM campus_purchase_invoice i WHERE i.school_id=p.school_id AND i.purchase_id=p.id
              AND i.state='pending') verify_invoice,
          EXISTS(SELECT 1 FROM campus_purchase_invoice i WHERE i.school_id=p.school_id AND i.purchase_id=p.id
              AND i.state IN ('verified','rejected') AND EXISTS(SELECT 1 FROM campus_purchase_share s
                WHERE s.school_id=i.school_id AND s.invoice_id=i.id AND s.applied_cents>0)
              AND NOT EXISTS(SELECT 1 FROM campus_purchase_credit c WHERE c.school_id=i.school_id AND c.invoice_id=i.id
                AND c.state='pending')) needs_claim
        FROM campus_purchase_current p WHERE p.school_id=1
        """;
    private static Entry read(Account a,ResultSet r) throws SQLException {
        long id=r.getLong("id"),owner=r.getLong("owner_id"),unit=r.getLong("unit_id");
        long head=r.getLong("approver"),finance=r.getLong("reviewer"),pending=r.getLong("pending_amount");
        Long hall=r.getObject("hall_id",Long.class);
        boolean mine=owner==a.id(),manager=head==a.id() && a.eligible(1,unit),reviewer=finance==a.id() && a.has("finance");
        boolean receive=!mine && (hall==null?manager:r.getBoolean("receiver"));
        boolean ready=r.getBoolean("ready"),verify=r.getBoolean("verify_invoice"),claim=r.getBoolean("needs_claim");
        String state=r.getString("state");
        String task=reviewer && r.getBoolean("review_credit")?"红字发票复核":switch(state) {
            case "pending" -> manager?"采购审批":"";
            case "contract" -> mine?"上传采购合同":"";
            case "review" -> reviewer?"采购合同审核":"";
            case "active" -> {
                if(receive && pending>0) yield "到货验收";
                if(reviewer && verify) yield "发票与批次核对";
                if(mine && claim) yield "采购转报账";
                if(mine && ready) yield "登记发票对账";
                if(mine && r.getLong("accepted")==r.getLong("spent") && pending==0) yield "登记到货或结清";
                yield "";
            }
            default -> "";
        };
        var row=new Row(id,r.getString("purchase_no"),r.getString("title"),r.getString("supplier"),
            r.getString("person"),r.getString("unit_name"),r.getInt("version_no"),state,hall,
            Objects.toString(r.getString("hall_name"),""),r.getInt("budget_year"),r.getString("project_code"),
            r.getString("project_name"),r.getLong("amount_cents"),r.getLong("held_cents"),r.getLong("accepted"),
            r.getLong("claiming"),r.getLong("spent"),r.getBoolean("warning"),mine,!task.isEmpty(),task,
            r.getTimestamp("created_at").toInstant().toString());
        return new Entry(row,owner,unit,head,finance,receive,r.getInt("budget_version"),r.getString("reason"),
            r.getObject("contract_id",Long.class),r.getObject("contract_preview",Long.class),pending,ready,verify,claim);
    }
    static Optional<Entry> find(JdbcTemplate db,Account actor,long id) {
        if(!member(actor)) return Optional.empty();
        return db.query(SELECT+" AND p.id=?",(r,n)->read(actor,r),actor.id(),id).stream().filter(e->e.visible(actor)).findFirst();
    }
    Entry get(Account actor,long id,boolean lock) {
        if(lock) db.queryForList("SELECT id FROM campus_purchase WHERE school_id=1 AND id=? FOR UPDATE",Long.class,id);
        return find(db,actor,id).orElseThrow(OfficeError::forbidden);
    }
    List<String> actions(Entry e,Account actor) {
        var actions=new ArrayList<>(e.actions(actor));
        var row=e.row();
        if(!Set.of("active","closed").contains(row.state)) return actions;
        if(row.mine && store.count("""
            SELECT COUNT(*) FROM campus_purchase_share s WHERE s.school_id=1 AND s.purchase_id=?
             AND s.state IN ('verified','rejected','settled') AND s.remaining_cents>0
             AND NOT EXISTS (SELECT 1 FROM campus_purchase_credit c WHERE c.school_id=s.school_id
               AND c.invoice_id=s.invoice_id AND c.state='pending')
            """,row.id)>0) actions.add("red");
        if(store.count("SELECT COUNT(*) FROM campus_purchase_credit WHERE school_id=1 AND purchase_id=? AND state='pending'",row.id)>0) {
            actions.remove("close");
            if(e.finance(actor)) actions.addAll(List.of("redApprove","redDeny"));
        }
        if(PurchaseStock.manages(e)) {
            if(store.count("""
                SELECT COUNT(*) FROM campus_purchase_batch b WHERE b.school_id=1 AND b.purchase_id=? AND b.status='accepted'
                  AND NOT EXISTS (SELECT 1 FROM campus_stock_item s WHERE s.school_id=b.school_id AND s.batch_id=b.id)
                """,row.id)>0) actions.add("stockIn");
            if(store.count("SELECT COUNT(*) FROM campus_stock_item WHERE school_id=1 AND purchase_id=?",row.id)>0)
                actions.addAll(List.of("issue","count"));
        }
        return actions;
    }
    List<Entry> entries(Account actor) {
        return entries(actor,false);
    }
    private List<Entry> entries(Account actor,boolean desk) {
        if(!member(actor)) return List.of();
        // A credit may still require review on a completed purchase. Never filter solely on p.state.
        String active=desk?"""
            AND (p.owner_id=? OR p.state IN ('pending','review','active') OR EXISTS (
                 SELECT 1 FROM campus_purchase_credit cr WHERE cr.school_id=p.school_id
                    AND cr.purchase_id=p.id AND cr.state='pending'))
            """:"";
        return db.query(SELECT+active+"""
            AND (? IN (p.owner_id,p.approver,p.reviewer) OR EXISTS(SELECT 1 FROM campus_food_effective d
              WHERE d.school_id=p.school_id AND d.hall_id=p.hall_id AND d.duty='fix' AND d.user_id=?))
            ORDER BY p.id DESC
            """,(r,n)->read(actor,r),desk?new Object[]{actor.id(),actor.id(),actor.id(),actor.id()}:
            new Object[]{actor.id(),actor.id(),actor.id()}).stream().filter(e->e.visible(actor)).toList();
    }
    List<Row> list(Account actor,boolean desk) {
        return entries(actor,desk).stream().map(Entry::row).filter(r->!desk || r.mine || r.todo).toList();
    }
    static boolean messageVisible(OfficeStore store,Account actor,long id,String key,boolean todo) {
        return find(store.db,actor,id).filter(e->todo?e.row.todo && key.equals("purchase-"+e.row.version):e.row.mine).isPresent();
    }
    static boolean mayDownload(OfficeStore store,Account actor,long upload) {
        return store.db.queryForList("""
            SELECT purchase_id FROM campus_purchase_event WHERE school_id=1 AND upload_id=?
            UNION SELECT purchase_id FROM campus_purchase_paper WHERE school_id=1 AND upload_id=?
            """,Long.class,upload,upload).stream().anyMatch(id->find(store.db,actor,id).filter(e->e.privateFiles(actor) ||
                store.count("SELECT COUNT(*) FROM campus_purchase_batch WHERE school_id=1 AND purchase_id=? AND receipt_id=?",id,upload)>0)
                .isPresent());
    }
    static void checkDirectory(OfficeStore store,Account next) {
        if(store.count("""
            SELECT COUNT(*) FROM campus_purchase WHERE school_id=1 AND (state NOT IN ('cancelled','closed','rejected') OR EXISTS
                (SELECT 1 FROM campus_purchase_credit c WHERE c.school_id=1 AND c.purchase_id=campus_purchase.id AND c.state='pending')) AND
              ((owner_id=? AND (unit_id<>? OR NOT ?)) OR (head_id=? AND (unit_id<>? OR NOT ?)) OR (finance_id=? AND NOT ?))
            """,next.id(),next.unitId(),applicant(next),next.id(),next.unitId(),member(next)&&next.has("department_head"),
            next.id(),member(next)&&next.has("finance"))>0) throw conflict("该人员有在途采购职责，请先办结采购或配置临时代理");
    }
    List<Long> receivers(long hall,long owner) {
        return db.queryForList("""
            SELECT user_id FROM campus_food_effective WHERE school_id=1 AND hall_id=? AND duty='fix' AND user_id<>?
            """,Long.class,hall,owner);
    }
    void event(Account actor,long id,String label,String note,Long upload) {
        if(db.update("UPDATE campus_purchase SET version_no=version_no+1 WHERE school_id=1 AND id=?",id)!=1) throw missing();
        db.update("""
            INSERT INTO campus_purchase_event(school_id,purchase_id,version_no,action_label,actor_id,note,upload_id)
            SELECT school_id,id,version_no,?,?,?,? FROM campus_purchase WHERE school_id=1 AND id=?
            """,label,actor.id(),note,upload,id);
        store.audit(actor.id(),"purchase_event",id);
        var owner=db.queryForObject("SELECT owner_id FROM campus_purchase WHERE school_id=1 AND id=?",Long.class,id);
        var order=find(db,store.user(owner),id).orElse(null);
        if(order==null) return; // Stock of a closed purchase outlives its requester.
        var recipients=new HashSet<>(List.of(owner,order.approver,order.reviewer));
        if(order.row.hallId!=null && order.pending>0) recipients.addAll(receivers(order.row.hallId,owner));
        for(long person:recipients) {
            var account=store.user(person);
            var item=find(db,account,id).orElse(null);
            if(item==null || person==actor.id()) continue;
            String key="purchase-"+order.row.version;
            if(item.row.todo) inbox.add(person,"purchase",id,key,"todo","采购待办",item.row.task);
            else if(person==owner) inbox.add(person,"purchase",id,key,"progress","采购进度","采购事项有新进展，请查阅");
        }
    }
}
