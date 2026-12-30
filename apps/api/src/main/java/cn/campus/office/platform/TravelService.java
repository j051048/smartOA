package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.TravelBook.Trip;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.platform.TravelRules.*;
import static cn.campus.office.platform.FinanceReview.yuan;

@Service @Profile("local")
class TravelService {
    private final OfficeStore store;
    private final TravelBook book;
    private final BudgetService budgets;
    private final ApprovalRouting routing;
    private final ClaimSubmissions claims;
    private final ObjectMapper mapper;
    private final TravelCash cash;
    TravelService(TravelBook book,BudgetService budgets,ApprovalRouting routing,ClaimSubmissions claims,ObjectMapper mapper,TravelCash cash) {
        this.book=book;this.store=book.store;this.budgets=budgets;this.routing=routing;
        this.claims=claims;this.mapper=mapper;this.cash=cash;
    }
    Policy policy(int version) {
        return store.db.query("""
            SELECT version_no,lodging_cents,meal_cents,local_cents,max_days,advance_percent,note
            FROM campus_travel_policy WHERE school_id=1 AND (?=0 OR version_no=?) ORDER BY version_no DESC LIMIT 1
            """,(r,n)->new Policy(r.getInt(1),r.getLong(2),r.getLong(3),r.getLong(4),r.getInt(5),r.getInt(6),r.getString(7)),
            version,version).stream().findFirst().orElse(new Policy(0,0,0,0,0,0,"尚未发布出差标准，请联系财务核定"));
    }
    Policy publish(Account actor,Fields f) {
        if(!actor.has("finance")||!PurchaseBook.member(actor))throw forbidden();
        SchoolModules.current(store).require("budgets");
        var p=Policy.parse(f);
        if(p.version()!=policy(0).version())throw conflict("出差标准已变更，请刷新");
        store.db.update("""
            INSERT INTO campus_travel_policy(school_id,version_no,lodging_cents,meal_cents,local_cents,max_days,advance_percent,note,actor_id)
            VALUES(1,?,?,?,?,?,?,?,?)
            """,p.version()+1,p.lodgingCents(),p.mealCents(),p.localCents(),p.maxDays(),p.advancePercent(),p.note(),actor.id());
        store.audit(actor.id(),"travel_policy",p.version()+1);
        return policy(0);
    }
    long create(Account actor,Map<String,Object> input) {
        if(!PurchaseBook.applicant(actor))throw forbidden();
        SchoolModules.current(store).require("budgets");
        var form=Apply.parse(input);
        var hash=OfficeStore.digest(mapper.writeValueAsBytes(form));
        var db=store.db;
        db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,actor.id());
        var found=db.query("SELECT id,request_hash FROM campus_travel WHERE school_id=1 AND owner_id=? AND request_id=?",
            (r,n)->{
                if(!Arrays.equals(hash,r.getBytes(2)))throw conflict("同一请求号不可更改出差申请");
                return r.getLong(1);
            },actor.id(),form.request());
        if(!found.isEmpty())return found.getFirst();
        form.check(policy(0),AnnouncementRules.today());
        if(store.count("""
            SELECT COUNT(*) FROM campus_travel WHERE school_id=1 AND owner_id=? AND start_day<=? AND end_day>=?
              AND state NOT IN ('cancelled','closed','rejected')
            """,actor.id(),form.end(),form.start())>0)throw conflict("该时段已有未办结的出差申请");
        var route=Routing.assign(actor,store.accounts(null),routing.route(actor.unitId()).approvers(),List.of(1,2,4),Set.of());
        var hold=budgets.reservePurchase(actor,form.amount(),form.budget());
        String no="CL-"+UUID.randomUUID().toString().replace("-","").substring(0,12).toUpperCase(Locale.ROOT);
        db.update("""
            INSERT INTO campus_travel(school_id,travel_no,owner_id,unit_id,head_id,finance_id,principal_id,
              request_id,request_hash,policy_version,origin,destination,start_day,end_day,reason,amount_cents,advance_cents,
              held_cents,budget_year,budget_version,project_code,warning,state)
            VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending')
            """,no,actor.id(),actor.unitId(),route.get(0).id(),route.get(1).id(),route.get(2).id(),
            form.request(),hash,form.policy(),form.origin(),form.destination(),form.start(),form.end(),form.reason(),
            form.amount(),form.advance(),form.amount(),form.budget().year(),form.budget().version(),form.budget().projectCode(),hold.warning());
        long id=store.insertedId();
        budgets.travelEntry(actor,id,"hold",form.amount(),hold.available());
        book.event(actor,id,"申请出差并预占经费",form.reason());
        return id;
    }
    private void state(long id,String state) {
        store.db.update("UPDATE campus_travel SET state=? WHERE school_id=1 AND id=?",state,id);
    }
    private void release(Account actor,Trip t) {
        budgets.moveTravel(actor,t.row().id(),t.choice(),t.row().heldCents(),null,false,t.row().warning());
    }
    void act(Account actor,long id,Fields f) {
        var t=book.get(actor,id,true);
        var r=t.row();
        String action=f.text("action",20),note=f.text("note",500);
        if(r.version()!=f.id("version"))throw conflict("差旅单已变更，请刷新后核对");
        if(!t.actions(actor).contains(action)) {
            if(action.equals("claim")&&r.mine()&&r.state().equals("active"))throw conflict("请在出差结束日或之后报销");
            throw forbidden();
        }
        String label;
        switch(action) {
            case "approve" -> {
                if(r.state().equals("finance")) {
                    f.only("version","action","note","cashierId");
                    long cashier=f.id("cashierId");
                    if(book.cashiers(t).stream().noneMatch(a->a.id()==cashier))
                        throw conflict("请选择独立的在岗出纳，不能由申请人或审批人经手");
                    store.db.update("UPDATE campus_travel SET cashier_id=? WHERE school_id=1 AND id=?",cashier,id);
                    state(id,r.advanceCents()>0?"leader":"active");
                    label="财务核准并指定出纳";
                } else {
                    f.only("version","action","note");
                    boolean head=r.state().equals("pending");
                    state(id,head?"finance":"advance");
                    label=head?"部门审批通过":"校领导批准借款";
                }
            }
            case "reject","cancel","cancelTrip" -> {
                f.only("version","action","note");
                if(action.equals("cancelTrip")) {
                    store.db.update("UPDATE campus_travel SET state='refund',abandoned=1 WHERE school_id=1 AND id=?",id);
                    label="取消行程，待全额归还借款";
                } else {
                    release(actor,t);
                    state(id,action.equals("reject")?"rejected":"cancelled");
                    label=action.equals("reject")?"申请退回，释放经费":"撤销申请，释放经费";
                }
            }
            case "claim" -> { submit(actor,t,f,note); label="提交差旅报销"; }
            case "payAdvance","payBalance","returnMoney" -> {
                boolean paid=action.equals("payAdvance"),refund=action.equals("returnMoney");
                cash.record(actor,t,f,paid?"advance":refund?"refund":"supplement",
                    paid?r.advanceCents():refund?r.refundCents():r.supplementCents());
                state(id,paid?"active":refund?"verifyRefund":"posting");
                label=paid?"出纳支付借款":refund?"提交还款回单":"出纳支付报销差额";
            }
            case "confirmRefund","denyRefund" -> {
                f.only("version","action","note");
                boolean confirm=action.equals("confirmRefund");
                if(store.db.update("""
                    UPDATE campus_travel_money SET state=? WHERE school_id=1 AND travel_id=?
                      AND kind='refund' AND state='pending' AND amount_cents=? AND actor_id<>?
                    """,confirm?"confirmed":"denied",id,r.refundCents(),actor.id())!=1) throw conflict("待收款信息已变更");
                if(confirm && t.abandoned())release(actor,t);
                state(id,confirm?"posting":"refund");
                label=confirm?"出纳确认收款":"退回还款回单";
            }
            case "post" -> { cash.post(actor,t,f);state(id,"closed");label="差旅清账并记账"; }
            default -> throw invalid("无效差旅操作");
        }
        book.event(actor,id,label,note);
    }
    record Transfer(Trip trip,long amount,String expense) implements ClaimSubmissions.Source {
        public boolean replaces(OfficeStore store,ClaimAccess.Claim old) {
            return old.state().equals("rejected") && Objects.equals(trip.row().claimId(),old.id()) &&
                store.count("SELECT COUNT(*) FROM campus_travel_claim WHERE school_id=1 AND travel_id=? AND revision_id=?",
                    trip.row().id(),old.id())==1;
        }
        public void bind(OfficeStore store,BudgetService budgets,Account actor,long id,long cents) {
            if(trip.owner()!=actor.id() || actor.unitId()!=trip.unit() || amount!=cents)throw forbidden();
            var r=trip.row();
            if(store.db.update("""
                UPDATE campus_travel SET current_claim=?,state='reviewing' WHERE school_id=1 AND id=?
                AND state IN ('active','returned') AND version_no=?
                """,id,r.id(),r.version())!=1)throw conflict("差旅单已转报账");
            store.db.update("INSERT INTO campus_travel_claim(school_id,travel_id,revision_id,expense_json) VALUES(1,?,?,?)",
                r.id(),id,expense);
            budgets.moveTravel(actor,r.id(),trip.choice(),amount,id,false,r.warning());
        }
    }
    private void submit(Account actor,Trip trip,Fields f,String note) {
        f.only("action","version","note","legs","lodgingCents","mealCents","localCents","attachmentIds","materialCodes","ruleVersion");
        var r=trip.row();
        var e=Expense.read(f,policy(trip.policyVersion()),r.origin(),r.destination(),LocalDate.parse(r.start()),
            LocalDate.parse(r.end()),r.amountCents());
        String detail=r.no()+" · "+r.start()+" 至 "+r.end()+"，"+r.origin()+" 往返 "+r.destination()+
            "，标准 V"+trip.policyVersion()+"。跨城交通 "+yuan(e.total()-e.lodgingCents()-e.mealCents()-e.localCents())+
            " 元，住宿 "+yuan(e.lodgingCents())+" 元，伙食 "+yuan(e.mealCents())+" 元，市内交通 "+yuan(e.localCents())+
            " 元。已借 "+yuan(r.paidCents())+" 元，拟抵扣 "+yuan(Math.min(r.paidCents(),e.total()))+" 元。"+r.reason();
        var payload=new HashMap<String,Object>();
        payload.put("category","travel");
        payload.put("title",r.no()+" · "+r.destination().substring(0,r.destination().offsetByCodePoints(0,Math.min(72,r.destination().codePointCount(0,r.destination().length()))))+"差旅报销");
        payload.put("amountCents",e.total());payload.put("description",detail);
        payload.put("requestId",UUID.randomUUID().toString());
        payload.put("ruleVersion",f.id("ruleVersion"));
        payload.put("attachmentIds",f.list("attachmentIds",8));
        payload.put("materialCodes",f.list("materialCodes",8));
        if(r.claimId()!=null) {
            payload.put("previousId",r.claimId());
            payload.put("resubmissionNote",note);
        }
        claims.post(actor,payload,0,new Transfer(trip,e.total(),mapper.writeValueAsString(e)));
    }
    boolean finish(Account actor,ClaimAccess.Claim claim,boolean archive) {
        var ids=store.db.queryForList("SELECT travel_id FROM campus_travel_claim WHERE school_id=1 AND revision_id=?",Long.class,claim.id());
        if(ids.isEmpty())return false;
        long id=ids.getFirst();
        var t=book.get(store.user(claim.submitterId()),id,true);
        var r=t.row();
        if(!r.state().equals("reviewing") || !Objects.equals(r.claimId(),claim.id()) || claim.amountCents()+r.heldCents()!=r.amountCents()
            || !claim.category().equals("travel") || claim.budget()==null)throw conflict("差旅预占及报账关联异常");
        budgets.settle(actor,claim,archive);
        if(archive) {
            release(actor,t);
            state(id,r.paidCents()<claim.amountCents()?"supplement":r.paidCents()>claim.amountCents()?"refund":"posting");
        } else {
            budgets.moveTravel(actor,id,t.choice(),claim.amountCents(),null,true,r.warning());
            state(id,"returned");
        }
        book.event(actor,id,archive?"报销已归档，核算借款差额":"退回补正，恢复差旅预占",claim.claimNo());
        return true;
    }
}
