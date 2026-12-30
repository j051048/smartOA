package cn.campus.office.platform;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.TravelBook.Trip;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class TravelCash {
    private final OfficeStore store;
    private final FinanceFollowups followups;
    TravelCash(OfficeStore store,FinanceFollowups followups){this.store=store;this.followups=followups;}
    record Money(String kind,long amountCents,String date,String reference,OfficeFiles.File file,String actor,boolean confirmed){}
    record Entry(String no,String date,String debit,String credit,long amountCents,String summary){}
    static boolean mayDownload(OfficeStore store,Account a,long file) {
        return store.db.queryForList("SELECT travel_id FROM campus_travel_money WHERE school_id=1 AND upload_id=?",Long.class,file)
            .stream().anyMatch(id->TravelBook.find(store,a,id).filter(t->t.canSeeProof(a)).isPresent());
    }
    static boolean canExport(Trip t,Account actor) {
        return t.row().state().equals("closed") && (t.handlesCash(actor)||t.leadership(actor)||t.financial(actor));
    }
    List<Money> money(Trip t,Account actor) {
        boolean proof=t.canSeeProof(actor);
        return store.db.query("""
            SELECT m.kind,m.amount_cents,m.bank_day,m.bank_ref,u.id,u.file_name,u.file_size,p.display_name,m.state
            FROM campus_travel_money m JOIN campus_upload u ON m.school_id=u.school_id AND m.upload_id=u.id
            JOIN campus_user p ON p.school_id=m.school_id AND p.id=m.actor_id
            WHERE m.school_id=1 AND m.travel_id=? AND m.state<>'denied' ORDER BY m.id
            """,(r,n)->new Money(r.getString(1),r.getLong(2),r.getString(3),proof?r.getString(4):"",
                proof?new OfficeFiles.File(r.getLong(5),r.getString(6),r.getInt(7)):null,r.getString(8),
                r.getString(9).equals("confirmed")),t.row().id());
    }
    List<Entry> entries(long id) {
        return store.db.query("""
            SELECT voucher_no,entry_date,debit_code,credit_code,amount_cents,summary FROM campus_travel_entry
            WHERE school_id=1 AND travel_id=? ORDER BY kind
            """,(r,n)->new Entry(r.getString(1),r.getString(2),r.getString(3),r.getString(4),r.getLong(5),r.getString(6)),id);
    }
    private void requireClaim(Trip t) {
        var r=t.row();
        if(r.archiveNo().isEmpty() || r.claimCents()<=0 || store.count("""
            SELECT COUNT(*) FROM campus_budget_entry e JOIN campus_claim_revision c
              ON c.school_id=e.school_id AND c.id=e.revision_id
            WHERE e.school_id=1 AND e.revision_id=? AND e.kind='spend' AND e.phase=2
              AND e.budget_year=? AND e.version_no=? AND e.project_code=? AND c.state='approved'
              AND c.amount_cents=? AND c.submitter_id=? AND c.category='travel'
              AND NOT EXISTS(SELECT 1 FROM campus_pay_item i WHERE i.school_id=c.school_id AND i.revision_id=c.id)
            """,r.claimId(),r.budgetYear(),t.budgetVersion(),r.projectCode(),r.claimCents(),t.owner())!=1)
            throw conflict("归档、经费或付款来源异常，差旅不能结算");
        followups.requireSettled(r.claimId());
    }
    void record(Account actor,Trip t,Fields f,String kind,long expected) {
        f.only("action","version","note","reference","date","amountCents","uploadId");
        if(kind.equals("supplement")) requireClaim(t);
        if(expected<=0 || f.id("amountCents")!=expected)throw conflict("实收实付须与本次差额完全一致");
        String reference=f.text("reference",64).toUpperCase(Locale.ROOT);
        if(!reference.matches("[A-Z0-9_/.-]{6,64}"))throw invalid("银行流水号请填写 6 至 64 位英数字或 . _ / -");
        var day=PaymentService.date(f,"date",t.earliest());
        if(!kind.equals("advance") && store.count("""
            SELECT COUNT(*) FROM campus_travel_money WHERE school_id=1 AND travel_id=?
              AND active_kind='advance' AND bank_day>?
            """,t.row().id(),day)>0) throw invalid("还款或补付日期不能早于借款支付日");
        long upload=f.id("uploadId");
        OfficeFiles.lock(store,actor.id(),upload,0);
        byte[] hash=store.db.queryForObject("SELECT content_sha256 FROM campus_upload WHERE school_id=1 AND id=?",byte[].class,upload);
        // The API holds the exclusive school lock on cash writes, including checks against the normal payment register.
        if(store.count("""
            SELECT COUNT(*) FROM campus_travel_money WHERE school_id=1 AND (active_ref=? OR active_hash=?)
            """,reference,hash)>0 || store.count("SELECT COUNT(*) FROM campus_pay_reference WHERE school_id=1 AND UPPER(bank_ref)=?",reference)>0
            || store.count("SELECT COUNT(*) FROM campus_pay_receipt WHERE school_id=1 AND content_sha256=?",hash)>0
            || store.count("SELECT COUNT(*) FROM campus_attachment WHERE school_id=1 AND content_sha256=?",hash)>0)
            throw conflict("该银行流水或回单已使用，请核实原件");
        store.db.update("""
            INSERT INTO campus_travel_money(school_id,travel_id,kind,amount_cents,bank_ref,bank_day,upload_id,file_hash,actor_id,state)
            VALUES(1,?,?,?,?,?,?,?,?,?)
            """,t.row().id(),kind,expected,reference,day,upload,hash,actor.id(),kind.equals("refund")?"pending":"confirmed");
    }
    void post(Account actor,Trip t,Fields f) {
        f.only("action","version","note","date","expenseAccount","bankAccount","advanceAccount");
        var r=t.row();
        if(!t.abandoned())requireClaim(t);
        String expense=f.text("expenseAccount",40),bank=f.text("bankAccount",40),advance=f.text("advanceAccount",40);
        if(store.count("SELECT IF(?=? OR ?=? OR ?=?,1,0)",expense,bank,advance,bank,advance,expense)>0)
            throw invalid("差旅费、银行存款、个人借款的科目不能相同");
        var date=PaymentService.date(f,"date",t.earliest());
        var rows=money(t,actor);
        long cash=0;
        for(var m:rows) {
            if(!m.confirmed || date.isBefore(LocalDate.parse(m.date)))throw conflict("请确认收付并核对入账日期");
            cash+=m.kind.equals("refund")?-m.amountCents:m.amountCents;
        }
        if(t.cashier()==actor.id() || t.owner()==actor.id() || r.paidCents()!=r.advanceCents() || r.heldCents()!=0 ||
            r.returnedCents()!=r.refundCents() || cash!=r.claimCents() || rows.isEmpty() || store.count("""
              SELECT COUNT(*) FROM campus_travel_money m JOIN campus_upload u ON u.school_id=m.school_id AND u.id=m.upload_id
              WHERE m.school_id=1 AND m.travel_id=? AND m.state='confirmed'
                AND m.file_hash=u.content_sha256 AND u.content_sha256=UNHEX(SHA2(u.payload,256))
                AND IF(m.kind='refund',m.actor_id=?,m.actor_id=?)
              """,r.id(),t.owner(),t.cashier())!=rows.size()) throw conflict("借款、还款、付款或回单核对不平，暂不能记账");
        entry(actor,t,date,"advance",r.paidCents(),advance,bank,"预付差旅借款");
        entry(actor,t,date,"offset",r.offsetCents(),expense,advance,"差旅费抵扣借款");
        entry(actor,t,date,"supplement",r.supplementCents(),expense,bank,"支付差旅报销款");
        entry(actor,t,date,"refund",r.returnedCents(),bank,advance,"收回差旅余款");
    }
    private void entry(Account actor,Trip t,LocalDate date,String kind,long amount,String debit,String credit,String summary) {
        if(amount<=0)return;
        store.db.update("""
            INSERT INTO campus_travel_entry(school_id,travel_id,kind,voucher_no,entry_date,amount_cents,debit_code,credit_code,summary,actor_id)
            VALUES(1,?,?,?,?,?,?,?,?,?)
            """,t.row().id(),kind,PaymentService.number("CLJZ"),date,amount,debit,credit,t.row().no()+" "+summary,actor.id());
    }
    byte[] export(Trip t,Account actor) {
        if(!canExport(t,actor))throw forbidden();
        var row=t.row();
        var sheet=new VoucherWorkbook.Sheet("差旅记账凭证","凭证号","入账日期","摘要","借方","借方金额（元）","贷方","贷方金额（元）",
            "出差人","经费项目","报账号","归档号");
        for(var e:entries(row.id())) {
            var amount=BigDecimal.valueOf(e.amountCents,2);
            sheet.add(e.no,e.date,e.summary,e.debit,amount,e.credit,amount,row.person(),row.projectCode(),row.claimNo(),row.archiveNo());
        }
        var proof=new VoucherWorkbook.Sheet("收付明细","出差单号","业务","日期","金额（元）","流水号","经办人");
        for(var m:money(t,actor))proof.add(row.no(),switch(m.kind){case "advance"->"预借款";case "refund"->"已归还";default->"报销付款";},
            m.date,BigDecimal.valueOf(m.amountCents,2),m.reference,m.actor);
        store.audit(actor.id(),"travel_export",row.id());
        return VoucherWorkbook.pack(List.of(sheet,proof),"差旅结算");
    }
}
