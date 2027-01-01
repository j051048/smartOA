package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import static cn.campus.office.platform.OfficeError.*;

/** Single projection for the approval drawer, summary cards and the in-transaction batch guard. */
@Service
@Profile("local")
class ApprovalSummary {
    private final VoucherStore vouchers;
    private final JointReports joint;
    private final RiskCenterReports reports;
    private final FinanceClearance clearance;
    private final FinanceFollowups followups;

    ApprovalSummary(VoucherStore vouchers,JointReports joint,
                     RiskCenterReports reports,FinanceClearance clearance,FinanceFollowups followups) {
        this.vouchers=vouchers; this.joint=joint;
        this.reports=reports; this.clearance=clearance; this.followups=followups;
    }

    record Row(String name,String quantity,Long unitPriceCents,Long amountCents,int page,int line,List<Double> box) {}
    record Receipt(long id,String name,int pages,List<Row> lines) {}
    record Brief(long id,int revision,boolean waiting,boolean late,boolean formal,int pendingChecks,
        int materialGaps,int discrepancies,boolean needsVerification,int contracts,int high,int medium,int manual,
        int contractsPending,int receipts,int pendingReceipts,int incompleteReceipts,int overLimit,long thresholdCents,
        String thresholdBasis,List<Receipt> receiptPages) {}

    Brief summarize(OfficeStore.Account actor,ClaimAccess.Claim claim,boolean linesAllowed) {
        long id=claim.id();
        var bill=vouchers.view(claim,null);
        var combo=joint.view(claim,bill);
        var checks=clearance.view(claim,actor,followups.sources(id,false),bill,combo);
        var docs=reports.contracts(List.of(id)).getOrDefault(id,List.of());
        int count=(int)claim.attachments().stream().filter(a->"contract".equals(a.code())).count();
        return project(id,claim.revision(),count,bill,combo,checks,docs,linesAllowed);
    }

    static Brief project(long id,int revision,int count,FinanceReview.Result bill,JointReview.Result combo,
                         FinanceClearance.Report checks,List<ContractReview.Document> docs,boolean linesAllowed) {
        int high=0,medium=0,manual=0,pending=count,over=0,incomplete=0,receipts=0,pendingReceipts=0;
        if(count!=docs.size()) throw conflict("合同清单已变化，请刷新");
        for(var doc:docs) {
            if(doc.review()!=null) pending--;
            if(doc.analysis()==null) { manual++; continue; }
            for(var risk:doc.analysis().findings()) switch(risk.level()) {
                case "high" -> high++;
                case "medium" -> medium++;
                case "manual" -> manual++;
            }
        }
        var pages=new ArrayList<Receipt>();
        for(var item:checks.items()) {
            if(!item.key().startsWith("receipt-")) continue;
            receipts++;
            if(!FinanceClearance.cleared(item,checks.history())) pendingReceipts++;
            var doc=bill.documents().stream().filter(d->Objects.equals(d.id(),item.attachmentId())).findFirst().orElse(null);
            if(doc==null || !"ready".equals(doc.state()) || !"receipt".equals(doc.kind())) { incomplete++; continue; }
            boolean missing=doc.totalCents()==null || doc.lines().isEmpty();
            for(var line:doc.lines()) {
                var measured=bill.thresholdBasis().read(line);
                if(measured==null) missing=true;
                else if(measured>=bill.thresholdCents()) over++;
            }
            if(missing) incomplete++;
            if(linesAllowed && ApprovalBriefApi.declared(doc.declared()) && doc.pages()>0)
                pages.add(new Receipt(doc.id(),doc.name(),doc.pages(),doc.lines().stream()
                    .map(l->new Row(l.name(),l.quantity(),l.unitPriceCents(),l.amountCents(),l.page(),l.line(),l.box())).toList()));
        }
        int gaps=combo.requirements().stream().mapToInt(c->Math.max(0,c.min()-c.submitted())).sum();
        int discrepancies=(int)combo.findings().stream().filter(f->!"manual".equals(f.level())).count()
            +(int)bill.issues().stream().filter(i->"warning".equals(i.level()) && !i.code().endsWith("_at_or_above_limit")).count()
            +(int)checks.items().stream().filter(i->"block".equals(i.level())).count();
        boolean verify=!"ready".equals(combo.status()) || !combo.findings().isEmpty() || !bill.issues().isEmpty()
            || combo.documents().stream().anyMatch(d->!"ready".equals(d.state()));
        return new Brief(id,revision,checks.waiting(),checks.late(),checks.formal(),
            checks.formal() || checks.late()?checks.outstanding():0,gaps,discrepancies,verify,count,high,medium,manual,
            pending,receipts,pendingReceipts,incomplete,over,bill.thresholdCents(),bill.thresholdBasis().name(),pages);
    }

    static boolean quick(Brief b) {
        return b.formal() && !b.waiting() && !b.late() && b.pendingChecks()==0 && b.materialGaps()==0
            && b.discrepancies()==0 && !b.needsVerification() && b.high()==0 && b.medium()==0 && b.manual()==0
            && b.contractsPending()==0 && b.pendingReceipts()==0 && b.incompleteReceipts()==0 && b.overLimit()==0;
    }

    void checkBatch(OfficeStore.Account actor, ClaimAccess.Claim claim, boolean approve) {
        var seats=claim.flow().steps().stream().filter(s->s.stage()==claim.stage()).toList();
        if(seats.size()!=1 || !"primary".equals(seats.getFirst().kind()) || !"pending".equals(seats.getFirst().state()))
            throw conflict("会签、加签或已变化的节点请单独办理");
        if(!approve) return;
        if(claim.budget()!=null && (claim.budget().warning() || !"held".equals(claim.budget().state())))
            throw conflict("经费状态需单独核对");
        if(!quick(summarize(actor,claim,false))) throw conflict("当前审核结果需单独核对，请打开详情办理");
    }
}
