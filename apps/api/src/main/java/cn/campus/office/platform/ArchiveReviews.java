package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.ClaimAccess.Claim;
import cn.campus.office.platform.ContractReview.Evidence;
import static cn.campus.office.platform.OfficeError.conflict;

/** Read the signed revision once, in the archive transaction. Never enqueue, retry or render OCR here. */
@Service @Profile("local")
class ArchiveReviews {
    private final OfficeStore store;
    private final ObjectMapper mapper;
    private final VoucherStore vouchers;
    private final RiskCenterReports reports;
    private final JointReports joint;
    private final JointWorker jointReader;
    private final FinanceClearance clearance;
    private final FinanceFollowups followups;
    private final MaterialPreviews previews;
    private final MaterialCatalog catalog;
    private final RiskPolicies policies;
    private final ClaimFlow flow;

    ArchiveReviews(OfficeStore store,ObjectMapper mapper,VoucherStore vouchers,RiskCenterReports reports,
                   JointReports joint,JointWorker jointReader,FinanceClearance clearance,FinanceFollowups followups,
                   MaterialPreviews previews,MaterialCatalog catalog,RiskPolicies policies,ClaimFlow flow) {
        this.store=store; this.mapper=mapper; this.vouchers=vouchers; this.reports=reports;
        this.joint=joint; this.jointReader=jointReader; this.clearance=clearance; this.followups=followups;
        this.previews=previews; this.catalog=catalog; this.policies=policies; this.flow=flow;
    }

    record Routing(String ruleName,int ruleVersion,List<Integer> stages,int requiredVersion,
                   List<Integer> requiredStages,List<Integer> coStages) {}

    Map<String,Object> capture(Claim claim) {
        long id=claim.id();
        // Prevent a worker completing between the raw and corrected reads, including in pilot mode.
        var status=followups.sources(id,true);
        var bill=vouchers.view(claim,null);
        var agreements=reports.contracts(List.of(id));
        var contracts=ContractReview.report(claim,agreements.getOrDefault(id,List.of()),"full",false,false);
        var combo=joint.load(List.of(id),Map.of(id,bill),agreements,false).get(id);
        if(combo==null || combo.ruleVersion()!=claim.ruleVersion() || combo.documents().size()!=claim.attachments().size())
            throw conflict("归档材料与报账版本不一致，请重新核对");
        var checks=clearance.view(claim,null,status,bill,combo);
        var edition=catalog.archivedEdition(claim.ruleVersion());
        var frozen=flow.frozen(id);

        var out=new LinkedHashMap<String,Object>();
        out.put("review",readOnly(bill));
        out.put("contracts",contracts);
        out.put("joint",readOnly(combo));
        out.put("clearance",readOnly(checks));
        // Preserve the match instead of copying optimistic locking tokens into the downloadable file.
        out.put("clearedKeys",checks.items().stream().filter(i->FinanceClearance.cleared(i,checks.history()))
            .map(FinanceClearance.Item::key).toList());
        out.put("confirmedNoteIds",combo.history().stream().filter(n->combo.confirmed() && n.token().equals(combo.token()))
            .map(JointReview.Note::id).toList());
        out.put("policy",edition.policy());
        out.put("band",edition.match(claim.category(),claim.amountCents()));
        out.put("risk",policies.forClaim(id));
        out.put("flow",new Routing(claim.flow().ruleName(),claim.flow().ruleVersion(),frozen.stages(),
            frozen.required().version(),frozen.required().stages(),frozen.co().stream().map(FlowRules.Co::stage).toList()));
        out.put("previews",previews.snapshots(id));
        out.put("originals",originals(claim));
        out.put("marks",annotations(claim.attachments(),bill,contracts));
        return out;
    }

    static FinanceReview.Result readOnly(FinanceReview.Result r) {
        return new FinanceReview.Result(r.status(),r.requiresManualReview(),r.thresholdCents(),r.updatedAt(),
            r.claimAmountCents(),r.invoiceTotalCents(),r.receiptTotalCents(),r.documents(),r.issues(),r.editVersion(),
            "",false,r.history(),r.thresholdBasis());
    }
    static JointReview.Result readOnly(JointReview.Result r) {
        var notes=r.history().stream().map(n->new JointReview.Note(n.id(),n.actor(),n.createdAt(),n.note(),"")).toList();
        return new JointReview.Result(r.status(),r.claimAmountCents(),r.ruleVersion(),r.policyName(),r.editVersion(),
            "",false,r.confirmed(),notes,r.documents(),r.requirements(),r.findings());
    }
    private static FinanceClearance.Item readOnly(FinanceClearance.Item i) {
        return new FinanceClearance.Item(i.key(),i.title(),i.level(),i.attachmentId(),i.messages(),"");
    }
    static FinanceClearance.Report readOnly(FinanceClearance.Report r) {
        var history=r.history().stream().map(e->new FinanceClearance.Entry(readOnly(e.item()),e.actor(),e.decision(),
            e.note(),e.createdAt(),e.late(),e.riskVersion(),e.thresholdCents(),e.thresholdBasis())).toList();
        return new FinanceClearance.Report(r.formal(),false,r.late(),r.waiting(),r.riskVersion(),r.thresholdCents(),
            r.thresholdBasis(),r.items().stream().map(ArchiveReviews::readOnly).toList(),history,r.outstanding());
    }

    record Source<T>(String state,int attempt,String engineVersion,String error,String resultSha256,T result) {}
    record Original(long id,String code,String sha256,Source<FinanceReview.Facts> voucher,
                    Source<JointReview.Source> joint,Source<ContractReview.Analysis> contract) {}

    // The digest refers to the database JSON text as read. Store only typed fields, never untrusted extra keys.
    static <T> Source<T> source(String state,int attempt,String version,String error,String json,T result) {
        String hash=json==null?null:HexFormat.of().formatHex(OfficeStore.digest(json.getBytes(StandardCharsets.UTF_8)));
        if(!"ready".equals(state)) return new Source<>(Objects.toString(state,"not_run"),attempt,version,error,hash,null);
        if(result==null) return new Source<>("failed",attempt,version,"invalid_evidence",hash,null);
        return new Source<>(state,attempt,version,error,hash,result);
    }

    private List<Original> originals(Claim claim) {
        // Read before any voucher edit (including removed rows). No current-engine filter on original evidence.
        var files=store.db.query("""
            SELECT u.id,a.material_code,a.content_sha256,
                   f.state,f.attempt,f.engine_version,f.error_code,f.result_json,
                   j.state,j.attempt,j.engine_version,j.error_code,j.source_json,
                   t.state,t.attempt_count,c.engine,c.error_code,c.analysis,c.pages
              FROM campus_attachment a
              JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key
                 AND u.content_sha256=a.content_sha256
              LEFT JOIN campus_finance_review f ON f.school_id=a.school_id AND f.revision_id=a.revision_id
                 AND f.attachment_id=a.id AND f.content_sha256=a.content_sha256 AND f.material_code=a.material_code
              LEFT JOIN campus_joint_source j ON j.school_id=a.school_id AND j.revision_id=a.revision_id
                 AND j.attachment_id=a.id AND j.content_sha256=a.content_sha256
              LEFT JOIN campus_contract_report c ON c.school_id=a.school_id AND c.revision_id=a.revision_id
                 AND c.attachment_id=a.id AND c.source_sha256=a.content_sha256 AND a.material_code='contract'
              LEFT JOIN campus_risk_task t ON t.school_id=c.school_id AND t.id=c.task_id AND t.kind='contract'
                 AND t.revision_id=a.revision_id AND t.attachment_id=a.id
             WHERE a.school_id=1 AND a.revision_id=? ORDER BY a.id
            """,(r,n)->{
            byte[] hash=r.getBytes(3);
            String bill=r.getString(8),extra=r.getString(13),contract=r.getString(18);
            String task=r.getString(14);
            return new Original(r.getLong(1),r.getString(2),HexFormat.of().formatHex(hash),
                source(r.getString(4),r.getInt(5),r.getString(6),r.getString(7),bill,RiskCenterReports.facts(mapper,bill,false)),
                source(r.getString(9),r.getInt(10),r.getString(11),r.getString(12),extra,jointReader.read(extra,hash)),
                source("succeeded".equals(task)?"ready":task,r.getInt(15),r.getString(16),r.getString(17),contract,
                    RiskCenterReports.analysis(mapper,contract,r.getInt(19))));
        },claim.id());
        if(!files.stream().map(Original::id).toList().equals(claim.attachments().stream().map(ClaimAccess.Attachment::id).toList()))
            throw conflict("归档原件清单或文件摘要不一致，请核对附件");
        return files;
    }

    record Label(String title,String level) {}
    record Mark(Evidence e,Label finding) {}
    record Annotated(long id,String name,int pages,boolean voucher,List<Mark> marks) {}

    // Freeze the original annotated-evidence.ts / voucher.ts layout decisions, including color and line numbering.
    static List<Annotated> annotations(List<ClaimAccess.Attachment> files,FinanceReview.Result bill,ContractReview.Report contracts) {
        var out=new ArrayList<Annotated>();
        for(var file:files) {
            var c=contracts.documents().stream().filter(d->d.id()==file.id()).findFirst().orElse(null);
            if(c!=null && "ready".equals(c.state()) && c.analysis()!=null && c.pages()>0) {
                var marks=c.analysis().findings().stream().flatMap(f->f.evidence().stream().filter(e->e.valid(c.pages()))
                    .map(e->new Mark(e,new Label(f.title(),f.level())))).toList();
                out.add(new Annotated(file.id(),file.name(),c.pages(),false,marks));
                continue;
            }
            var v=bill.documents().stream().filter(d->d.id()==file.id()).findFirst().orElse(null);
            if(v==null || !"ready".equals(v.state()) || "unknown".equals(v.kind()) || v.pages()<1) continue;
            var marks=new ArrayList<Mark>();
            Long total="invoice".equals(v.kind())?bill.invoiceTotalCents():bill.receiptTotalCents();
            for(var e:v.evidence()) {
                boolean mismatch=("合计金额".equals(e.field()) || "价税合计".equals(e.field()))
                    && total!=null && bill.claimAmountCents()>0 && total!=bill.claimAmountCents();
                mark(marks,v.pages(),new Evidence(e.page(),e.line(),e.text(),e.confidence(),e.box()),e.field(),mismatch);
            }
            for(int i=0;i<v.lines().size();i++) {
                var line=v.lines().get(i);
                if(line.manual()) continue;
                Long amount=bill.thresholdBasis().read(line);
                mark(marks,v.pages(),new Evidence(line.page(),line.line(),line.evidence(),line.confidence(),line.box()),
                    "明细 "+(i+1)+" · "+line.name(),amount!=null && amount>=bill.thresholdCents());
            }
            out.add(new Annotated(file.id(),file.name(),v.pages(),true,List.copyOf(marks)));
        }
        return List.copyOf(out);
    }
    private static void mark(List<Mark> marks,int pages,Evidence e,String title,boolean warning) {
        if(e.valid(pages)) marks.add(new Mark(e,new Label(title,warning?"high":e.confidence()<.85?"medium":"low")));
    }
}
