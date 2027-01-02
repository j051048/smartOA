package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

/** A single choice controls routing and the second approval. Never accept payment state from a client. */
@RestController
@Profile("local")
@RequestMapping("/api/v1")
class PaymentPolicyApi {
    private final OfficeStore store;
    PaymentPolicyApi(OfficeStore store) { this.store=store; }

    record Policy(String mode,Long cashierId,int version) {}
    record Settings(String mode,boolean secondaryApproval,Long cashierId,int version,List<PaymentBook.Cashier> cashiers) {}

    static Policy current(OfficeStore store) {
        return store.db.query("""
            SELECT mode,cashier_id,version_no FROM campus_payment_policy
            WHERE school_id=1 ORDER BY version_no DESC LIMIT 1
            """,(r,n)->new Policy(r.getString(1),r.getObject(2,Long.class),r.getInt(3)))
            .stream().findFirst().orElse(new Policy("strict",null,0));
    }

    private Settings view(Account user) {
        if(!user.has("super_admin")) throw forbidden();
        SchoolModules.current(store).require("budgets");
        var policy=current(store);
        var staff=store.approvers().stream().filter(a->Routing.qualified(a,2,0))
            .map(a->new PaymentBook.Cashier(a.id(),a.name())).toList();
        return new Settings(policy.mode(),policy.mode().equals("strict"),policy.cashierId(),policy.version(),staff);
    }

    @GetMapping("/admin/payment-policy")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Settings read(@AuthenticationPrincipal Ticket ticket) { return view(ticket.user()); }

    @PutMapping("/admin/payment-policy")
    @Transactional(isolation=Isolation.READ_COMMITTED)
    public Settings update(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var user=store.writing(ticket.token(),true);
        var before=view(user);
        var f=new Fields(body).only("mode","cashierId","version");
        if(Budgets.number(f,"version",0,Integer.MAX_VALUE)!=before.version())
            throw conflict("付款设置已变化，请刷新后重新核对");
        String mode=f.text("mode",12);
        if(!Set.of("simple","strict").contains(mode)) throw invalid("请选择有效的付款模式");
        Long cashier=body.get("cashierId")==null?null:f.id("cashierId");
        if(cashier==null && mode.equals("simple")) throw invalid("简易模式须指定默认出纳");
        if(cashier!=null && before.cashiers().stream().noneMatch(c->cashier.equals(c.id())))
            throw invalid("请选择仍在岗的财务人员担任出纳");
        if(mode.equals(before.mode()) && Objects.equals(cashier,before.cashierId())) return before;
        store.db.update("""
            INSERT INTO campus_payment_policy(school_id,version_no,mode,cashier_id,actor_id) VALUES(1,?,?,?,?)
            """,before.version()+1,mode,cashier,user.id());
        store.audit(user.id(),"payment_policy",before.version()+1);
        return view(user);
    }

    // Deliberately independent of the finance-only ledger projection. No bank numbers, notes or employee names.
    record Progress(String state,String label,String description,String paidOn,String entryDate,boolean receiptUploaded) {}
    private Progress status(String state,String label,String text) { return new Progress(state,label,text,"","",false); }

    @GetMapping("/claims/{id}/payment")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Progress progress(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        var user=ticket.user();
        if(!user.has("teacher") || store.count("""
            SELECT COUNT(*) FROM campus_archive a JOIN campus_claim_revision r
              ON r.school_id=a.school_id AND r.id=a.revision_id
            WHERE a.school_id=1 AND r.id=? AND r.submitter_id=? AND r.state='approved'
            """,id,user.id())!=1) throw forbidden();
        if(!SchoolModules.current(store).budgets()) return status("disabled","已归档","学校未启用付款管理，请向财务核实。");
        if(store.count("SELECT COUNT(*) FROM campus_travel_claim WHERE school_id=1 AND revision_id=?",id)>0)
            return status("travel","差旅结算","请在差旅与借款的原申请中查看抵扣、补付和还款。");
        var rows=PaymentLedger.claims(store,List.of(id));
        if(rows.isEmpty() || Set.of("blocked","mismatch").contains(rows.getFirst().status()))
            return status("blocked","待财务核对","财务正在核对付款条件，请以财务确认结果为准。");
        return store.db.query("""
            SELECT i.state,i.paid_on,v.entry_date,t.item_id IS NOT NULL uploaded
            FROM campus_pay_item i
            LEFT JOIN campus_pay_receipt t ON t.school_id=i.school_id AND t.item_id=i.id
            LEFT JOIN campus_pay_voucher v ON v.school_id=i.school_id AND v.item_id=i.id AND v.direction=1
            WHERE i.school_id=1 AND i.revision_id=? ORDER BY i.id DESC LIMIT 1
            """,(r,n)->{
                String state=r.getString(1),paid=Objects.toString(r.getString(2),""),posted=Objects.toString(r.getString(3),"");
                boolean receipt=r.getBoolean(4);
                return switch(state) {
                    case "pending" -> status(state,"付款审批中","财务已提交付款批次，等待校领导审批。");
                    case "ready" -> status(state,"待出纳付款","已分配出纳，等待核实银行付款结果。");
                    case "paid" -> new Progress(state,"已登记付款",receipt?"回单已上传，等待会计入账。到账以银行实际记录为准。":"出纳已登记付款，等待上传回单。到账以银行实际记录为准。",paid,"",receipt);
                    case "posted" -> new Progress(state,"已入账","会计已生成记账凭证。到账以银行实际记录为准。",paid,posted,receipt);
                    case "failed" -> status(state,"付款未成功","审批已通过，财务将重新核对付款。无需重复报账。");
                    case "reversing" -> new Progress(state,"冲正复核中","原付款正在核对，等待冲正确认。",paid,posted,receipt);
                    case "reversed" -> status(state,"已冲正","原付款已冲正，等待财务重新安排。");
                    default -> status("waiting","待重新安排","付款批次已退回，财务将重新核对。");
                };
            },id).stream().findFirst().orElseGet(()->status("waiting","已归档待付款","财务尚未组批，请以实际银行记录为准。"));
    }
}
