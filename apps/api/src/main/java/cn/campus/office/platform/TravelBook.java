package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.platform.TravelRules.*;

@Service @Profile("local")
class TravelBook {
    final OfficeStore store;
    private final WxInbox inbox;
    TravelBook(OfficeStore store,WxInbox inbox){this.store=store;this.inbox=inbox;}
    record Row(long id,String no,int version,String state,String person,String unit,String origin,String destination,
               String start,String end,String reason,String projectCode,String projectName,int budgetYear,
               long amountCents,long advanceCents,long paidCents,long heldCents,long claimCents,long offsetCents,
               long supplementCents,long refundCents,long returnedCents,boolean warning,boolean mine,boolean todo,
               String task,Long claimId,String claimNo,String archiveNo,String createdAt) {}
    record Trip(Row row,long owner,long unit,long head,long finance,long leader,long cashier,int budgetVersion,
                int policyVersion,boolean abandoned,String expense,String archivedAt) {
        boolean financial(Account a) {return a.id()==finance && a.has("finance");}
        boolean handlesCash(Account a) {return a.id()==cashier && a.has("finance");}
        boolean leadership(Account a) {return a.id()==leader && a.has("school_leader");}
        boolean visible(Account a) {
            return PurchaseBook.member(a) && (a.id()==owner || a.id()==head && a.eligible(1,unit)
                || financial(a)||handlesCash(a)||leadership(a));
        }
        boolean canSeeProof(Account a) {return visible(a)&&(a.id()==owner||financial(a)||handlesCash(a));}
        boolean candidate(Account a) {
            return a.id()!=owner && a.id()!=finance && a.id()!=head && a.id()!=leader && PurchaseBook.member(a) && a.has("finance");
        }
        Budgets.Choice choice(){return new Budgets.Choice(row.budgetYear,budgetVersion,row.projectCode);}
        List<String> actions(Account a) {
            if(!visible(a))return List.of();
            var actions=new ArrayList<String>();
            if(a.id()==owner && !abandoned) {
                if(Set.of("pending","finance","leader","advance","active","returned").contains(row.state))
                    actions.add(row.paidCents>0?"cancelTrip":"cancel");
                if(Set.of("active","returned").contains(row.state) && !LocalDate.parse(row.end).isAfter(AnnouncementRules.today()))
                    actions.add("claim");
            }
            if(!row.todo)return actions;
            switch(row.state) {
                case "pending","finance","leader" -> actions.addAll(List.of("approve","reject"));
                case "advance" -> actions.add("payAdvance");
                case "supplement" -> actions.add("payBalance");
                case "refund" -> actions.add("returnMoney");
                case "verifyRefund" -> actions.addAll(List.of("confirmRefund","denyRefund"));
                case "posting" -> actions.add("post");
            }
            return actions;
        }
        LocalDate earliest() {
            return Instant.parse(archivedAt.isBlank()?row.createdAt:archivedAt).atZone(ZoneId.of("Asia/Shanghai")).toLocalDate();
        }
    }
    static final String QUERY="""
        SELECT t.*,u.display_name person,o.name unit_name,p.name project_name,c.claim_no,c.amount_cents cost,
            ar.archive_no,ar.archived_at,x.expense_json,ad.amount_cents paid,rf.amount_cents returned,
            COALESCE(h.agent_id,t.head_id) effective_head,COALESCE(f.agent_id,t.finance_id) effective_finance,
            COALESCE(l.agent_id,t.principal_id) effective_leader
        FROM campus_travel t
        JOIN campus_user u ON u.school_id=t.school_id AND u.id=t.owner_id
        JOIN campus_org_unit o ON o.school_id=t.school_id AND o.id=t.unit_id
        JOIN campus_budget_project p ON p.school_id=t.school_id AND p.budget_year=t.budget_year
          AND p.version_no=t.budget_version AND p.project_code=t.project_code
        LEFT JOIN campus_claim_revision c ON c.school_id=t.school_id AND c.id=t.current_claim
        LEFT JOIN campus_archive ar ON ar.school_id=t.school_id AND ar.revision_id=c.id
        LEFT JOIN campus_travel_claim x ON x.school_id=t.school_id AND x.revision_id=c.id
        LEFT JOIN campus_travel_money ad ON ad.school_id=t.school_id AND ad.travel_id=t.id AND ad.active_kind='advance'
        LEFT JOIN campus_travel_money rf ON rf.school_id=t.school_id AND rf.travel_id=t.id AND rf.active_kind='refund' AND rf.state='confirmed'
        LEFT JOIN campus_travel_event hd ON hd.school_id=t.school_id AND hd.travel_id=t.id AND hd.version_no=2
          AND hd.action_label='部门审批通过'
        LEFT JOIN campus_travel_event fn ON fn.school_id=t.school_id AND fn.travel_id=t.id AND fn.version_no=3
          AND fn.action_label='财务核准并指定出纳'
        LEFT JOIN campus_travel_event ld ON ld.school_id=t.school_id AND ld.travel_id=t.id AND ld.version_no=4
          AND ld.action_label='校领导批准借款'
        LEFT JOIN campus_flow_active h ON h.school_id=t.school_id AND h.unit_id=t.unit_id AND h.stage=1 AND h.user_id=t.head_id
          AND h.agent_id NOT IN(COALESCE(fn.actor_id,0),COALESCE(ld.actor_id,0),t.owner_id,t.finance_id,t.principal_id,COALESCE(t.cashier_id,0))
        LEFT JOIN campus_flow_active f ON f.school_id=t.school_id AND f.unit_id=t.unit_id AND f.stage=2 AND f.user_id=t.finance_id
          AND f.agent_id NOT IN(COALESCE(hd.actor_id,0),COALESCE(ld.actor_id,0),t.owner_id,t.head_id,t.principal_id,COALESCE(t.cashier_id,0),COALESCE(h.agent_id,0))
        LEFT JOIN campus_flow_active l ON l.school_id=t.school_id AND l.unit_id=t.unit_id AND l.stage=4 AND l.user_id=t.principal_id
          AND l.agent_id NOT IN(COALESCE(hd.actor_id,0),COALESCE(fn.actor_id,0),t.owner_id,t.head_id,t.finance_id,COALESCE(t.cashier_id,0),COALESCE(h.agent_id,0),COALESCE(f.agent_id,0))
        WHERE t.school_id=1
        """;
    private static Trip read(Account a,java.sql.ResultSet r)throws java.sql.SQLException {
        long owner=r.getLong("owner_id"),head=r.getLong("effective_head"),finance=r.getLong("effective_finance"),
            principal=r.getLong("effective_leader"),cashier=r.getLong("cashier_id");
        boolean mine=a.id()==owner,abandoned=r.getBoolean("abandoned");
        long paid=r.getLong("paid"),cost=abandoned?0:r.getLong("cost");
        String state=r.getString("state"),archive=Objects.toString(r.getString("archive_no"),"");
        boolean clearing=abandoned || !archive.isBlank();
        var net=clearing?Net.of(paid,cost):new Net(0,0,0);
        String task=switch(state) {
            case "pending" -> head==a.id()?"出差审批":"";
            case "finance" -> finance==a.id()?"核准差旅及出纳":"";
            case "leader" -> principal==a.id()?"借款审批":"";
            case "advance" -> cashier==a.id()?"支付差旅借款":"";
            case "active","returned" -> mine && !r.getDate("end_day").toLocalDate().isAfter(AnnouncementRules.today())
                ?(state.equals("active")?"办理差旅报销":"补正差旅报销"):"";
            case "refund" -> mine?"归还差旅余款":"";
            case "verifyRefund" -> cashier==a.id()?"确认差旅还款":"";
            case "supplement" -> cashier==a.id()?"支付差旅差额":"";
            case "posting" -> finance==a.id()?"差旅冲销入账":"";
            default -> "";
        };
        var row=new Row(r.getLong("id"),r.getString("travel_no"),r.getInt("version_no"),state,r.getString("person"),
            r.getString("unit_name"),r.getString("origin"),r.getString("destination"),r.getString("start_day"),
            r.getString("end_day"),r.getString("reason"),r.getString("project_code"),r.getString("project_name"),
            r.getInt("budget_year"),r.getLong("amount_cents"),r.getLong("advance_cents"),paid,r.getLong("held_cents"),
            cost,net.offset(),net.supplement(),net.refund(),r.getLong("returned"),r.getBoolean("warning"),mine,
            !task.isEmpty(),task,r.getObject("current_claim",Long.class),Objects.toString(r.getString("claim_no"),""),
            archive,r.getTimestamp("created_at").toInstant().toString());
        var at=r.getTimestamp("archived_at");
        return new Trip(row,owner,r.getLong("unit_id"),head,finance,principal,cashier,r.getInt("budget_version"),
            r.getInt("policy_version"),abandoned,r.getString("expense_json"),at==null?"":at.toInstant().toString());
    }
    List<Account> cashiers(Trip trip) {
        // A temporary approver must remain excluded even when their delegation has expired.
        var reserved=new HashSet<>(store.db.queryForList("""
            SELECT actor_id FROM campus_travel_event WHERE school_id=1 AND travel_id=?
            UNION SELECT head_id FROM campus_travel WHERE school_id=1 AND id=?
            UNION SELECT finance_id FROM campus_travel WHERE school_id=1 AND id=?
            UNION SELECT principal_id FROM campus_travel WHERE school_id=1 AND id=?
            """,Long.class,trip.row.id,trip.row.id,trip.row.id,trip.row.id));
        return store.approvers().stream().filter(trip::candidate).filter(a->!reserved.contains(a.id())).toList();
    }
    List<Row> list(Account actor,boolean desk) {
        if(!PurchaseBook.member(actor))return List.of();
        // For other participants, only actionable states can contribute to the dashboard. Keep the
        // final role/assignment check below, including temporary delegations and handovers.
        String states=desk?" AND (t.owner_id=? OR t.state IN ('pending','finance','leader','advance','verifyRefund','supplement','posting'))":"";
        return store.db.query(QUERY+"""
            AND ? IN(t.owner_id,t.cashier_id,COALESCE(h.agent_id,t.head_id),COALESCE(f.agent_id,t.finance_id),
              COALESCE(l.agent_id,t.principal_id))
            """+states+" ORDER BY t.id DESC",(r,n)->read(actor,r),
            desk?new Object[]{actor.id(),actor.id()}:new Object[]{actor.id()}).stream().filter(t->t.visible(actor))
            .map(Trip::row).filter(r->!desk || r.mine || r.todo).toList();
    }
    static Optional<Trip> find(OfficeStore store,Account actor,long id) {
        return store.db.query(QUERY+" AND t.id=?",(r,n)->read(actor,r),id).stream().filter(t->t.visible(actor)).findFirst();
    }
    Trip get(Account actor,long id,boolean lock) {
        if(lock) store.db.queryForList("SELECT id FROM campus_travel WHERE school_id=1 AND id=? FOR UPDATE",Long.class,id);
        return find(store,actor,id).orElseThrow(OfficeError::forbidden);
    }
    static boolean messageVisible(OfficeStore s,Account a,long id,String key,boolean todo) {
        return find(s,a,id).filter(t->todo?t.row.todo && key.equals("travel-"+t.row.version):t.row.mine).isPresent();
    }
    void event(Account actor,long id,String label,String note) {
        store.db.update("UPDATE campus_travel SET version_no=version_no+1 WHERE school_id=1 AND id=?",id);
        store.db.update("""
            INSERT INTO campus_travel_event(school_id,travel_id,version_no,actor_id,action_label,note)
            SELECT school_id,id,version_no,?,?,? FROM campus_travel WHERE school_id=1 AND id=?
            """,actor.id(),label,note,id);
        store.audit(actor.id(),"travel_event",id);
        long owner=store.db.queryForObject("SELECT owner_id FROM campus_travel WHERE school_id=1 AND id=?",Long.class,id);
        var t=get(store.user(owner),id,false);
        for(long person:new HashSet<>(List.of(owner,t.head,t.finance,t.leader,t.cashier))) {
            if(person==0 || person==actor.id())continue;
            var target=find(store,store.user(person),id).orElse(null);
            if(target==null)continue;
            String key="travel-"+t.row.version;
            if(target.row.todo) inbox.add(person,"travel",id,key,"todo","差旅待办",target.row.task);
            else if(person==owner) inbox.add(person,"travel",id,key,"progress","差旅进度",label);
        }
    }
    static void checkDirectory(OfficeStore store,Account user) {
        boolean member=PurchaseBook.member(user);
        if(store.count("""
            SELECT COUNT(*) FROM campus_travel WHERE school_id=1 AND state NOT IN ('closed','cancelled','rejected')
              AND ((owner_id=? AND (unit_id<>? OR NOT ?)) OR (head_id=? AND (unit_id<>? OR NOT ?))
               OR (? IN(finance_id,cashier_id) AND NOT ?) OR (principal_id=? AND NOT ?))
            """,user.id(),user.unitId(),PurchaseBook.applicant(user),user.id(),user.unitId(),member&&user.has("department_head"),
             user.id(),member&&user.has("finance"),user.id(),member&&user.has("school_leader"))>0)
             throw conflict("该人员有未办结的差旅或借款，请先处理在途事项");
    }
}
