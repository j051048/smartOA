package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

/** Read-only projection of existing checks. Never serialize reviewer histories, OCR text or write tokens here. */
@RestController
@Profile("local")
@RequestMapping("/api/v1/claims/{id}/brief")
class ApprovalBriefApi {
    private final OfficeStore store;
    private final ClaimAccess access;
    private final VoucherStore vouchers;
    private final JointReports joint;
    private final RiskCenterReports reports;
    private final FinanceClearance clearance;
    private final FinanceFollowups followups;

    ApprovalBriefApi(OfficeStore store,ClaimAccess access,VoucherStore vouchers,JointReports joint,
                     RiskCenterReports reports,FinanceClearance clearance,FinanceFollowups followups) {
        this.store=store; this.access=access; this.vouchers=vouchers; this.joint=joint;
        this.reports=reports; this.clearance=clearance; this.followups=followups;
    }

    record Row(String name,String quantity,Long unitPriceCents,Long amountCents,int page,int line,List<Double> box) {}
    record Receipt(long id,String name,int pages,List<Row> lines) {}
    record Brief(long id,int revision,boolean waiting,boolean late,boolean formal,int pendingChecks,
        int materialGaps,int discrepancies,boolean needsVerification,int contracts,int high,int medium,int manual,
        int contractsPending,int receipts,int pendingReceipts,int incompleteReceipts,int overLimit,long thresholdCents,
        String thresholdBasis,List<Receipt> receiptPages) {}

    static boolean showReceipt(OfficeStore.Account actor,ClaimAccess.Claim claim,String scope) {
        // The scope is derived from this revision's assignment AFTER checking the caller's visibility.
        return actor.id()!=claim.submitterId() &&
            ((scope.equals("preview") && actor.has("department_head")) ||
             (scope.equals("full") && (actor.has("school_leader") || actor.has("finance"))));
    }
    static boolean declared(String code) {
        return "receipt".equals(code) || "acceptance".equals(code);
    }

    @GetMapping
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Brief read(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        var actor=ticket.user();
        var claim=access.get(actor,id);
        boolean linesAllowed=showReceipt(actor,claim,access.contractScope(actor,claim));
        var bill=vouchers.view(claim,null);
        var combo=joint.view(claim,bill);
        var checks=clearance.view(claim,actor,followups.sources(id,false),bill,combo);
        var docs=reports.contracts(List.of(id)).getOrDefault(id,List.of());
        int count=(int)claim.attachments().stream().filter(a->"contract".equals(a.code())).count();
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
            if(linesAllowed && declared(doc.declared()) && doc.pages()>0)
                pages.add(new Receipt(doc.id(),doc.name(),doc.pages(),doc.lines().stream()
                    .map(l->new Row(l.name(),l.quantity(),l.unitPriceCents(),l.amountCents(),l.page(),l.line(),l.box())).toList()));
        }
        int gaps=combo.requirements().stream().mapToInt(c->Math.max(0,c.min()-c.submitted())).sum();
        int discrepancies=(int)combo.findings().stream().filter(f->!"manual".equals(f.level())).count()
            +(int)bill.issues().stream().filter(i->"warning".equals(i.level()) && !i.code().endsWith("_at_or_above_limit")).count()
            +(int)checks.items().stream().filter(i->"block".equals(i.level())).count();
        boolean verify=!"ready".equals(combo.status()) || !combo.findings().isEmpty() || !bill.issues().isEmpty()
            || combo.documents().stream().anyMatch(d->!"ready".equals(d.state()));
        return new Brief(id,claim.revision(),checks.waiting(),checks.late(),checks.formal(),
            checks.formal() || checks.late()?checks.outstanding():0,gaps,discrepancies,verify,count,high,medium,manual,
            pending,receipts,pendingReceipts,incomplete,over,bill.thresholdCents(),bill.thresholdBasis().name(),pages);
    }

    private void requireReceipt(OfficeStore.Account actor,long id,long file) {
        var claim=access.get(actor,id);
        if(!showReceipt(actor,claim,access.contractScope(actor,claim)) ||
            claim.attachments().stream().noneMatch(a->a.id()==file && declared(a.code()))) throw forbidden();
    }

    @GetMapping("/receipts/{attachmentId}/pages/{page}")
    public ResponseEntity<byte[]> page(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
            @PathVariable long attachmentId,@PathVariable int page) {
        requireReceipt(ticket.user(),id,attachmentId);
        var source=vouchers.original(id,attachmentId);
        if(!"receipt".equals(source.facts().kind())) throw forbidden();
        if(page<1 || page>source.facts().pages()) throw invalid("签收单页码超出范围");
        var jpeg=LocalDocumentProcess.page(source.bytes(),page);
        var actor=store.actor(ticket.token());
        requireReceipt(actor,id,attachmentId);
        store.audit(actor.id(),"voucher_page",source.attachment());
        return ResponseEntity.ok().contentType(MediaType.IMAGE_JPEG).cacheControl(CacheControl.noStore())
            .header("X-Content-Type-Options","nosniff").body(jpeg);
    }
}
