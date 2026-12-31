package cn.campus.office.platform;

import java.math.BigDecimal;
import java.util.*;
import cn.campus.office.platform.VoucherWorkbook.Sheet;
import static cn.campus.office.platform.PaymentBook.*;

/** Read-only reconciliation. The only budget expense is the existing phase-2 spend. */
final class PaymentLedger {
    private PaymentLedger() {}
    record Claim(long id,String claimNo,String archiveNo,String title,long unitId,String unitName,long submitterId,
                 String submitterName,String archivedAt,String projectCode,long amountCents,long budgetCents,long paidCents,
                 long voucherCents,String status,String issue,boolean selectable,String dispatchReason) {}

    // One row per attempt. Reference and journal legs are unique by item and direction, so
    // retries never multiply the approved amount. Inspect historical attempts even if net zero.
    private static final String LEDGER="""
        SELECT r.id,r.claim_no,a.archive_no,s.title,r.unit_id,s.unit_name,r.submitter_id,s.submitter_name,
               a.archived_at,h.project_code,r.amount_cents,r.state='approved' AND a.claim_no=r.claim_no archived,
               h.kind='hold' AND e.kind='spend' AND e.budget_year=h.budget_year AND e.version_no=h.version_no
                 AND e.project_code=h.project_code AND j.unit_id=r.unit_id funded,
               w.notified_sources IS NOT NULL late_risk,trip.state travel_state,pd.reason dispatch_reason,
               (SELECT SUM(IF(m.kind='refund',-CAST(m.amount_cents AS SIGNED),CAST(m.amount_cents AS SIGNED)))
                FROM campus_travel_money m WHERE m.school_id=r.school_id AND m.travel_id=trip.id AND m.state='confirmed') travel_paid,
               (SELECT SUM(q.amount_cents) FROM campus_travel_entry q WHERE q.school_id=r.school_id AND q.travel_id=trip.id
                 AND q.kind IN ('offset','supplement')) travel_booked,
               i.state,i.active_revision,i.amount_cents attempted,p.amount_cents payment,x.amount_cents reversal,
               v.amount_cents positive,z.amount_cents negative,
               (i.amount_cents<>r.amount_cents OR b.unit_id<>r.unit_id
                OR (b.state='pending')<>(i.state='pending') OR (b.state='rejected')<>(i.state='rejected')
                OR b.total_cents<>(SELECT SUM(bi.amount_cents) FROM campus_pay_item bi
                                  WHERE bi.school_id=b.school_id AND bi.batch_id=b.id)
                OR (p.id IS NOT NULL)<>(i.paid_on IS NOT NULL) OR (x.id IS NOT NULL)<>(i.state='reversed')
                OR (p.id IS NOT NULL AND (p.actor_id<>b.cashier_id OR p.amount_cents<>i.amount_cents))
                OR (x.id IS NOT NULL AND x.amount_cents<>i.amount_cents)
                OR (t.item_id IS NOT NULL AND (p.id IS NULL OR t.actor_id<>b.cashier_id))
                OR (v.id IS NOT NULL AND (t.item_id IS NULL OR i.state NOT IN ('posted','reversing','reversed')
                    OR v.amount_cents<>i.amount_cents OR v.entry_date<i.paid_on
                    OR v.actor_id IN (b.cashier_id,b.approver_id,b.decision_by,r.submitter_id)))
                OR (i.state='posted' AND v.id IS NULL)
                OR (x.id IS NOT NULL AND (i.reverse_on IS NULL OR x.actor_id=i.reverse_by
                    OR (v.id IS NOT NULL AND z.id IS NULL)))
                OR (z.id IS NOT NULL AND (x.id IS NULL OR v.id IS NULL OR z.original_id<>v.id OR z.entry_date<v.entry_date OR z.entry_date<>i.reverse_on
                    OR z.amount_cents<>v.amount_cents OR z.debit_code<>v.debit_code OR z.credit_code<>v.credit_code))) bad
        FROM campus_archive a JOIN campus_claim_revision r ON r.school_id=a.school_id AND r.id=a.revision_id
        JOIN campus_submission s ON s.school_id=r.school_id AND s.revision_id=r.id
        LEFT JOIN campus_budget_entry h ON h.school_id=r.school_id AND h.revision_id=r.id AND h.phase=1
        LEFT JOIN campus_budget_entry e ON e.school_id=r.school_id AND e.revision_id=r.id AND e.phase=2
        LEFT JOIN campus_budget_project j ON j.school_id=h.school_id AND j.budget_year=h.budget_year
            AND j.version_no=h.version_no AND j.project_code=h.project_code
        LEFT JOIN campus_pay_dispatch pd ON pd.school_id=r.school_id AND pd.revision_id=r.id
        LEFT JOIN campus_finance_watch w ON w.school_id=r.school_id AND w.revision_id=r.id
        LEFT JOIN campus_travel_claim link ON link.school_id=r.school_id AND link.revision_id=r.id
        LEFT JOIN campus_travel trip ON trip.school_id=link.school_id AND trip.id=link.travel_id
        LEFT JOIN campus_pay_item i ON i.school_id=r.school_id AND i.revision_id=r.id
        LEFT JOIN campus_pay_batch b ON b.school_id=i.school_id AND b.id=i.batch_id
        LEFT JOIN campus_pay_reference p ON p.school_id=i.school_id AND p.item_id=i.id AND p.kind='payment'
        LEFT JOIN campus_pay_reference x ON x.school_id=i.school_id AND x.item_id=i.id AND x.kind='reversal'
        LEFT JOIN campus_pay_receipt t ON t.school_id=i.school_id AND t.item_id=i.id
        LEFT JOIN campus_pay_voucher v ON v.school_id=i.school_id AND v.item_id=i.id AND v.direction=1
        LEFT JOIN campus_pay_voucher z ON z.school_id=i.school_id AND z.item_id=i.id AND z.direction=-1
        WHERE a.school_id=1
        """;
    static List<Claim> claims(OfficeStore store,List<Long> ids) {
        var claims=new LinkedHashMap<Long,Claim>();
        String filter=ids.isEmpty()?"":" AND r.id IN ("+String.join(",",Collections.nCopies(ids.size(),"?"))+")";
        store.db.query(LEDGER+filter+" ORDER BY r.id DESC,i.id",(java.sql.ResultSet r)->{
            long id=r.getLong("id"), amount=r.getLong("amount_cents"),attempt=r.getLong("attempted");
            var prior=claims.get(id);
            long paid=(prior==null?0:prior.paidCents)+r.getLong("payment")-r.getLong("reversal");
            long booked=(prior==null?0:prior.voucherCents)+r.getLong("positive")-r.getLong("negative");
            String status=r.getLong("active_revision")==0?"waiting":r.getString("state");
            boolean funded=r.getBoolean("funded");
            boolean broken=!r.getBoolean("archived") || r.getBoolean("bad") || prior!=null && prior.status.equals("mismatch")
                || !balanced(status,amount,paid,booked);
            String issue="";
            if(broken) { status="mismatch"; issue="归档、付款流水、回单或凭证不一致，请核查"; }
            else if(!funded) {
                status=attempt>0?"mismatch":"blocked";
                issue="没有匹配的预算占用与扣减流水";
            } else if(r.getBoolean("late_risk")) {
                issue="有新增识别结果，请财务先跟进";
                if(status.equals("waiting")) status="blocked";
            }
            if(r.getString("travel_state")!=null) {
                paid=r.getLong("travel_paid");
                booked=r.getLong("travel_booked");
                boolean closed="closed".equals(r.getString("travel_state"));
                if(!funded || broken || attempt>0 || closed && (paid!=amount || booked!=amount) || !closed && booked!=0) {
                    status="mismatch"; issue="差旅冲销与付款数据不一致，请核对";
                } else {
                    status=closed?"posted":"blocked";
                    if(issue.isEmpty()&&!closed)issue="请在差旅与借款中核销，勿重复支付";
                }
            }
            claims.put(id,new Claim(id,r.getString("claim_no"),r.getString("archive_no"),r.getString("title"),r.getLong("unit_id"),
                r.getString("unit_name"),r.getLong("submitter_id"),r.getString("submitter_name"),
                r.getTimestamp("archived_at").toInstant().toString(),Objects.toString(r.getString("project_code"),""),
                amount,funded?amount:0,paid,booked,status,issue,status.equals("waiting"),
                status.equals("waiting")?Objects.toString(r.getString("dispatch_reason"),""):""));
        },ids.toArray());
        return List.copyOf(claims.values());
    }
    static boolean balanced(String state,long amount,long paid,long booked) {
        return switch(state) {
            case "waiting","pending","ready" -> paid==0 && booked==0;
            case "paid" -> paid==amount && booked==0;
            case "posted" -> paid==amount && booked==amount;
            case "reversing" -> paid==amount && (booked==0 || booked==amount);
            default -> false;
        };
    }

    private static BigDecimal money(long cents) { return BigDecimal.valueOf(cents,2); }
    private static final Map<String,String> LABELS=Map.ofEntries(
        Map.entry("waiting","待组批"),Map.entry("pending","待审批"),Map.entry("ready","待付款"),Map.entry("paid","待入账"),
        Map.entry("posted","已入账"),Map.entry("blocked","暂缓"),Map.entry("mismatch","差异"),Map.entry("reversing","冲正待审"),
        Map.entry("failed","付款失败"),Map.entry("rejected","审批退回"),Map.entry("reversed","已冲正"));
    static byte[] export(Center center) {
        var entries=new Sheet("记账凭证","凭证号","记账日期","原凭证号","报账单号","批次号","摘要","借方科目",
            "借方金额（元）","贷方科目","贷方金额（元）","记账人","银行流水号","归档号");
        var checks=new Sheet("四方对账","归档号","报账单号","事由","部门","报账人","项目编码","预算扣减（元）","报账（元）",
            "净付款（元）","净入账（元）","应付余额（元）","已付未入账（元）","状态","核查提示");
        var payments=new Sheet("付款明细","批次号","归档号","报账单号","报账人","金额（元）","状态","制单","审批","出纳",
            "付款日期","银行流水号","银行回单","冲正日期","冲正流水号","冲正原因");
        var items=new HashMap<Long,Item>();
        var batches=new HashMap<Long,String>();
        for(var b:center.batches()) for(var i:b.items()) {
            items.put(i.id(),i);
            batches.put(i.id(),b.batchNo());
            payments.add(b.batchNo(),i.archiveNo(),i.claimNo(),i.submitterName(),money(i.amountCents()),LABELS.get(i.state()),
                b.automatic()?"系统分派（原单财务 "+b.creatorName()+"）":b.creatorName(),
                b.automatic()?b.decisionName()+"（沿用报账签署，免二审）":b.decisionName(),
                b.cashierName(),i.paidOn(),i.bankRef(),i.receiptName(),i.reverseOn(),i.reverseRef(),i.reverseReason());
        }
        for(var v:center.vouchers()) {
            var i=items.get(v.itemId());
            var signed=money(v.direction()*v.amountCents());
            entries.add(v.voucherNo(),v.entryDate(),v.originalNo(),i.claimNo(),batches.get(i.id()),v.summary(),v.debitCode(),
                signed,v.creditCode(),signed,v.actorName(),v.direction()>0?i.bankRef():i.reverseRef(),i.archiveNo());
        }
        for(var c:center.claims()) checks.add(c.archiveNo(),c.claimNo(),c.title(),c.unitName(),c.submitterName(),c.projectCode(),
            money(c.budgetCents()),money(c.amountCents()),money(c.paidCents()),money(c.voucherCents()),
            money(c.amountCents()-c.paidCents()),money(c.paidCents()-c.voucherCents()),LABELS.get(c.status()),c.issue());
        return VoucherWorkbook.pack(List.of(entries,checks,payments),"付款与入账");
    }
}
