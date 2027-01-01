package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.util.MultiValueMap;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.MaterialPreviews.Task;
import static cn.campus.office.platform.FinanceReview.*;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.reimbursement.MaterialPolicy.MAX_CENTS;

@RestController @Profile("local")
@RequestMapping("/api/v1")
class MaterialPreviewApi {
    private final OfficeStore store;
    private final MaterialPreviews previews;
    private final ClaimAccess access;
    MaterialPreviewApi(OfficeStore store,MaterialPreviews previews,ClaimAccess access) {
        this.store=store; this.previews=previews; this.access=access;
    }
    record Item(long id,String name,String code,long taskId,long version,String state,String error,int pages,
        DocumentReview voucher,ContractReview.Analysis contract,List<Edit> history,List<ScanFields.Suggestion> scan) {}
    record Report(int ruleVersion,int riskVersion,long thresholdCents,List<Item> items,List<Issue> issues,
        Long invoiceTotalCents,Long receiptTotalCents,RiskPolicies.Basis thresholdBasis) {}
    record Progress(List<MaterialPreviews.Status> items) {}

    @GetMapping("/material-previews") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public ResponseEntity<Progress> progress(@AuthenticationPrincipal Ticket ticket,
                                             @RequestParam MultiValueMap<String,String> query) {
        var actor=ticket.user();
        if(!actor.enabled() || !actor.has("teacher") || actor.repairWorker() || actor.has("administrator")
                || actor.has("super_admin")) throw forbidden();
        if(query.size()!=1 || !query.containsKey("ids") || query.get("ids").size()!=1)
            throw invalid("请指定一组预审任务");
        var items=previews.status(actor.id(),taskIds(query.getFirst("ids")));
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(new Progress(items));
    }

    static List<Long> taskIds(String value) {
        if(value==null || value.length()>159) throw invalid("请选择 1 至 8 份预审任务");
        String[] parts=value.split(",",-1);
        if(parts.length>8) throw invalid("请选择 1 至 8 份预审任务");
        var ids=new LinkedHashSet<Long>();
        for(String part:parts) {
            if(!part.matches("[1-9][0-9]{0,18}")) throw invalid("预审任务编号无效");
            try {
                if(!ids.add(Long.parseLong(part))) throw invalid("请勿重复查询同一预审任务");
            } catch(NumberFormatException tooLarge) { throw invalid("预审任务编号无效"); }
        }
        return List.copyOf(ids);
    }

    private Account writer(Ticket ticket) {
        var user=store.writing(ticket.token(),false);
        if(!user.has("teacher")) throw forbidden();
        store.db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,user.id());
        return user;
    }

    @PostMapping("/material-previews") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Report preview(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> data) {
        var f=new Fields(data).only("attachmentIds","materialCodes","amountCents","retryId");
        var ids=f.list("attachmentIds",8).stream().map(Fields::positive).toList();
        var codes=f.list("materialCodes",8).stream().map(MaterialPreviewApi::code).toList();
        if(ids.size()!=codes.size() || new HashSet<>(ids).size()!=ids.size()) throw invalid("请逐一对应材料和类型，请勿重复添加");
        long amount=Budgets.number(f,"amountCents",0,MAX_CENTS);
        Long retry=data.containsKey("retryId")?f.id("retryId"):null;
        var user=writer(ticket);
        var context=previews.current();
        var tasks=new ArrayList<Task>();
        for(int i=0;i<ids.size();i++) tasks.add(previews.start(user,ids.get(i),codes.get(i),context,retry));
        if(retry!=null && tasks.stream().noneMatch(t->t.id()==retry)) throw conflict("待重试材料已变化，请刷新");
        var sources=new ArrayList<Source>();
        var comparisons=new ArrayList<Issue>();
        long contracts=tasks.stream().filter(t->t.code().equals("contract") || t.raw()!=null && t.raw().contract()!=null).count();
        for(int i=0;i<tasks.size();i++) {
            Task t=tasks.get(i);
            var file=t.file();
            duplicates(user,t,tasks.subList(0,i),comparisons);
            if(t.code().equals("contract") || t.raw()!=null && t.raw().contract()!=null) {
                if(t.state().equals("failed")) comparisons.add(new Issue("contract_failed","manual_review",
                    ContractReview.failure(t.error()),file.id(),null));
                else if(!t.code().equals("contract")) comparisons.add(new Issue("contract_type","warning",
                    "该凭证疑似合同，请核对原件。如清单含合同，请改选合同类别。",file.id(),null));
            } else if(!t.state().equals("skipped")) {
                sources.add(new Source(file.id(),file.name(),t.code(),t.displayState(),t.error(),null,false,t.facts(),
                    HexFormat.of().formatHex(file.hash())));
            }
        }
        var result=evaluate(amount,context.risk().thresholdCents(),context.risk().thresholdBasis(),sources,comparisons);
        var items=new ArrayList<Item>();
        for(int i=0;i<tasks.size();i++) {
            var t=tasks.get(i);
            long id=t.file().id();
            var voucher=t.facts()==null?null:result.documents().stream().filter(d->d.id()==id).findFirst().orElse(null);
            var contract=t.raw()==null?null:t.raw().contract();
            if(contract!=null && amount>0) contract=contract.forViewer(false,amount,contracts>1);
            String message=!t.state().equals("failed")?null:t.code().equals("contract")
                ? ContractReview.failure(t.error()) : FinanceReview.failure(t.error());
            items.add(new Item(id,t.file().name(),codes.get(i),t.id(),t.version(),t.displayState(),message,
                t.raw()==null?0:t.raw().pages(),voucher,contract,previews.history(t.id(),id,t.version()),ScanFields.from(t)));
        }
        return new Report(context.ruleVersion(),context.risk().version(),result.thresholdCents(),items,
            visibleIssues(result,amount),result.invoiceTotalCents(),result.receiptTotalCents(),result.thresholdBasis());
    }

    static String code(Object raw) {
        if(raw instanceof String code && (code.isEmpty() || code.matches("[a-z][a-z0-9_]{1,31}"))) return code;
        throw invalid("请核对材料类型");
    }
    static List<Issue> visibleIssues(Result result,long amount) {
        // A photograph can precede the amount by days. Zero means not filled in yet.
        if(amount>0) return result.issues();
        return result.issues().stream().filter(i->!Set.of("invoice_amount_mismatch","receipt_amount_mismatch")
            .contains(i.code())).toList();
    }
    private void duplicates(Account user,Task task,List<Task> earlier,List<Issue> issues) {
        long id=task.file().id();
        String number=task.facts()==null?null:task.facts().invoiceNumber();
        String code=task.facts()==null?null:task.facts().invoiceCode();
        for(var other:earlier) {
            boolean copy=Arrays.equals(task.file().hash(),other.file().hash());
            boolean same=other.facts()!=null && sameInvoice(number,code,other.facts().invoiceNumber(),other.facts().invoiceCode());
            boolean text=number!=null && other.facts()!=null && task.facts().textDigest()!=null
                && task.facts().textDigest().equals(other.facts().textDigest());
            if(copy || same || text) {
                issues.add(new Issue(copy?"duplicate_file":same?"duplicate_invoice":"duplicate_text","warning",
                    "与本单「"+other.file().name()+"」"+(copy?"原件相同":same?"发票号码相同":"识别文字一致")+"，请核对或移除重复项。",id,null));
                break;
            }
        }
        // Do not let an applicant probe other employees' invoice numbers.
        if(store.count("""
            SELECT EXISTS(SELECT 1 FROM campus_claim_revision c
            JOIN campus_attachment a ON a.school_id=c.school_id AND a.revision_id=c.id
            LEFT JOIN campus_finance_review q ON q.school_id=a.school_id AND q.attachment_id=a.id AND q.state='ready'
            """+RiskCenterReports.LATEST+"""
            WHERE c.school_id=1 AND c.submitter_id=? AND c.state IN ('in_review','approved')
              AND (a.content_sha256=? OR (IF(e.version_no IS NULL,q.invoice_number,e.invoice_number)=?
                AND (LENGTH(IF(e.version_no IS NULL,q.invoice_number,e.invoice_number))=20 OR IF(e.version_no IS NULL,q.invoice_code,e.invoice_code) IS NULL
                     OR ? IS NULL OR IF(e.version_no IS NULL,q.invoice_code,e.invoice_code)=?))))
            """,user.id(),task.file().hash(),number,code,code)>0)
            issues.add(new Issue("own_duplicate","warning","本人在审或已归档报账中有相同原件或发票号码，请核对是否重复。",id,null));
    }

    @PostMapping("/material-previews/{id}/corrections") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Object correct(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> data) {
        previews.correct(writer(ticket),id,data);
        return Map.of("ok",true);
    }

    @GetMapping("/material-previews/{id}/pages/{page}")
    public ResponseEntity<byte[]> page(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@PathVariable int page) {
        var jpeg=previews.page(ticket.user(),id,page);
        var user=store.actor(ticket.token());
        if(user.id()!=ticket.user().id() || !user.has("teacher")) throw forbidden();
        store.audit(user.id(),"material_preview_page",id);
        return ResponseEntity.ok().contentType(MediaType.IMAGE_JPEG).cacheControl(CacheControl.noStore())
            .header("X-Content-Type-Options","nosniff").body(jpeg);
    }

    @GetMapping("/claims/{id}/material-previews") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Object submitted(@AuthenticationPrincipal Ticket ticket,@PathVariable long id) {
        access.finance(ticket.user(),id);
        return Map.of("items",previews.snapshots(id));
    }
}
