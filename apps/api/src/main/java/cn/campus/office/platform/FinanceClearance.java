package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;

import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.ClaimAccess.Claim;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class FinanceClearance {
    private final OfficeStore store;
    private final VoucherStore vouchers;
    private final JointReports joint;
    private final RiskCenterReports reports;
    private final MaterialCatalog catalog;
    private final RiskPolicies policies;
    private final FinanceFollowups followups;
    private final ObjectMapper mapper;

    FinanceClearance(OfficeStore store,VoucherStore vouchers,JointReports joint,RiskCenterReports reports,
                     MaterialCatalog catalog,RiskPolicies policies,FinanceFollowups followups,ObjectMapper mapper) {
        this.store=store; this.vouchers=vouchers; this.joint=joint; this.reports=reports;
        this.catalog=catalog; this.policies=policies; this.followups=followups; this.mapper=mapper;
    }

    record Item(String key,String title,String level,Long attachmentId,List<String> messages,String token) {}
    record Entry(Item item,String actor,String decision,String note,String createdAt,boolean late,
                 int riskVersion,long thresholdCents,String thresholdBasis) {}
    record Report(boolean formal,boolean canReview,boolean late,boolean waiting,int riskVersion,
                  long thresholdCents,String thresholdBasis,List<Item> items,List<Entry> history,int outstanding) {}
    record Snapshot(Item item,boolean late,int riskVersion,long thresholdCents,String thresholdBasis) {}

    private String token(Object input) {
        return HexFormat.of().formatHex(OfficeStore.digest(mapper.writeValueAsString(input).getBytes(StandardCharsets.UTF_8)));
    }
    Map<Long,List<Entry>> history(Collection<Long> ids) {
        var records=new HashMap<Long,List<Entry>>();
        new NamedParameterJdbcTemplate(store.db).query("""
            SELECT snapshot_json,actor_name,decision,note,created_at,revision_id
            FROM campus_finance_check WHERE school_id=1 AND revision_id IN (:ids) ORDER BY id DESC
            """,Map.of("ids",ids),r->{
            Snapshot s=mapper.readValue(r.getString(1),Snapshot.class);
            records.computeIfAbsent(r.getLong(6),ignored->new ArrayList<>()).add(new Entry(s.item,r.getString(2),
                r.getString(3),r.getString(4),r.getTimestamp(5).toInstant().toString(),
                s.late,s.riskVersion,s.thresholdCents,s.thresholdBasis));
        });
        return records;
    }
    static boolean cleared(Item item,List<Entry> history) {
        return item.level.equals("info") || history.stream().anyMatch(e->e.item.token.equals(item.token));
    }
    static String receiptMode(FinanceReview.DocumentReview bill,boolean warning) {
        if(bill==null || !"ready".equals(bill.state()) || !"receipt".equals(bill.kind()) ||
            bill.totalCents()==null || bill.lines().isEmpty()) return "manual";
        return warning?"warning":"normal";
    }
    // Only the quoted heading can establish a printed edition. File names and typed labels are untrusted.
    private static final java.util.regex.Pattern EDITION=java.util.regex.Pattern.compile(
        "(?:事前申请[单表]|采购审批[单表])\\(?([ABC])版?\\)?$|(?:^|[^A-Z])([ABC])版?事前申请[单表]$");
    static String printedEdition(List<JointReview.Evidence> evidence) {
        var matches=new HashSet<String>();
        for(var line:evidence) {
            if(!"kind".equals(line.field())) continue;
            var text=java.text.Normalizer.normalize(line.text(),java.text.Normalizer.Form.NFKC)
                .replaceAll("(?U)\\s+","").toUpperCase(Locale.ROOT);
            var m=EDITION.matcher(text);
            if(m.find()) matches.add(m.group(1)==null?m.group(2):m.group(1));
        }
        return matches.size()==1?matches.iterator().next():"";
    }

    private final class Checklist {
        final long revision;
        final List<Item> items=new ArrayList<>();
        Checklist(long id) { revision=id; }
        void add(String key,String title,String level,Long attachment,List<String> messages,Object source) {
            var facts=messages.stream().distinct().sorted().toList();
            items.add(new Item(key,title,level,attachment,facts,token(List.of(revision,key,level,facts,source))));
        }
    }

    Report view(Claim claim,Account actor,FinanceFollowups.Status status) {
        var bill=vouchers.view(claim,null);
        return view(claim,actor,status,bill,joint.view(claim,bill));
    }

    Report view(Claim claim,Account actor,FinanceFollowups.Status status,FinanceReview.Result bill,JointReview.Result combo) {
        long id=claim.id();
        var w=followups.find(id);
        boolean late=w!=null && w.changed(status);
        boolean formal=catalog.formal(claim.ruleVersion());
        boolean assigned=claim.stage()==2 && claim.canDecide() && claim.state().equals("in_review");
        // The final archive has no acting reviewer, even if a late result is pending.
        boolean canReview=actor!=null && (assigned || (late && actor.id()==w.reviewer()));
        int risk=policies.forClaim(id).version();
        Map<Long,String> names=new HashMap<>();
        for(var f:claim.attachments()) names.put(f.id(),f.name());
        return assemble(id,status,bill,combo,formal,late,canReview,risk,names,
            late?reports.contracts(List.of(id)).getOrDefault(id,List.of()):List.of(),
            history(List.of(id)).getOrDefault(id,List.of()));
    }

    Report assemble(long id,FinanceFollowups.Status status,FinanceReview.Result bill,JointReview.Result combo,
                    boolean formal,boolean late,boolean canReview,int risk,Map<Long,String> names,
                    List<ContractReview.Document> contracts,List<Entry> history) {
        String basis=bill.thresholdBasis().name();
        var checklist=new Checklist(id);
        List<String> important=new ArrayList<>(),ordinary=new ArrayList<>();
        for(var d:combo.documents()) {
            var v=bill.documents().stream().filter(x->x.id()==d.id()).findFirst().orElse(null);
            if(Set.of("application_a","application_b","application_c").contains(d.code())) {
                String expected=d.code().substring("application_".length()).toUpperCase(Locale.ROOT);
                String printed=printedEdition(d.evidence());
                if(printed.isEmpty()) important.add(d.name()+" · 未能确认标题版本，请人工核对事前申请单 "+expected+" 版。");
                else if(!printed.equals(expected))
                    checklist.add("edition-"+d.id(),"事前申请单版本疑似不符 · "+d.name(),"block",d.id(),
                        List.of("本档要求 "+expected+" 版，原件标题识别为 "+printed+" 版。请退回换件，只有识别错误才可核实排除。"),
                        List.of(d,expected,printed));
            }
            if("contract".equals(d.kind()) && !"contract".equals(d.code())) {
                checklist.add("contract-"+d.id(),"疑似错分合同 · "+d.name(),"block",d.id(),
                    List.of("如确为合同，请退回改选合同类别并逐份复核。仅在查验原件证明不是合同时排除。"),
                    List.of(d,status.token()));
            }
            if(!Set.of("receipt","acceptance").contains(d.code()) && !"receipt".equals(d.kind()) &&
                    (v==null || !"receipt".equals(v.kind()))) continue;
            var warnings=bill.issues().stream().filter(i->Objects.equals(i.attachmentId(),d.id())).toList();
            var lines=new ArrayList<String>();
            var mode=receiptMode(v,!warnings.isEmpty());
            lines.add(switch(mode) {
                case "manual" -> "识别未完成或明细不全，请对照原件人工核对。";
                case "warning" -> "有预警或需要核实的字段，请核对原件和明细。";
                default -> "识别正常，请核对签收原件和明细。";
            });
            if(v!=null && v.totalCents()!=null)
                lines.add("票面合计 "+FinanceReview.yuan(v.totalCents())+" 元，明细 "+v.lines().size()+" 行。");
            warnings.forEach(i->lines.add(i.message()));
            checklist.add("receipt-"+d.id(),"签收单 · "+d.name(),mode.equals("normal")?"receipt":"explain",d.id(),lines,
                Arrays.asList(risk,basis,bill.thresholdCents(),v,d.kind(),d.state(),
                    bill.history().stream().filter(e->e.attachmentId()==d.id()).map(FinanceReview.Edit::version).toList()));
        }
        for(var issue:bill.issues()) {
            if(issue.attachmentId()!=null && checklist.items.stream().anyMatch(i->i.key.equals("receipt-"+issue.attachmentId()))) continue;
            String text=(issue.attachmentId()==null?"":names.getOrDefault(issue.attachmentId(),"附件")+" · ")+issue.message();
            ("warning".equals(issue.level()) || Set.of("missing_total","recognition_failed","incomplete_totals",
                "unknown_document","mixed_documents","no_text","missing_rows").contains(issue.code())?important:ordinary).add(text);
        }
        for(var finding:combo.findings()) {
            var group= !"manual".equals(finding.level())
                || Set.of("joint_incomplete","joint_contract").contains(finding.code())?important:ordinary;
            group.add(finding.message());
        }
        if(!combo.status().equals("ready")) important.add("有材料尚未完成联合识别。可稍后刷新，或先按原件逐项人工核验。");
        if(!important.isEmpty())
            checklist.add("differences","票据与材料异常","explain",null,important,
                List.of(combo.token(),bill.sourceToken(),bill.editVersion(),status.token()));
        if(!ordinary.isEmpty()) checklist.add("reference","辅助核对提示","info",null,ordinary,combo.token());
        if(late) {
            var lines=new ArrayList<String>();
            lines.add("本版二审之后识别结果有变化，须核查新增风险和原审批意见，记录处理措施。原审批和预算流水保持不变。");
            for(var c:contracts) {
                if(c.analysis()!=null) for(var finding:c.analysis().findings())
                    if(Set.of("high","medium","manual").contains(finding.level()))
                        lines.add(c.name()+" · "+finding.title()+" · "+finding.reason());
            }
            checklist.add("followup","延迟识别跟进","explain",null,lines,List.of(status.token(),combo.token()));
        }
        int outstanding=(int)checklist.items.stream().filter(i->!cleared(i,history)).count();
        return new Report(formal,canReview,late,status.waiting(),risk,bill.thresholdCents(),basis,checklist.items,history,outstanding);
    }

    void save(Claim claim,Account actor,Map<String,Object> body) {
        var status=followups.sources(claim.id(),true);
        var report=view(claim,actor,status);
        if(!report.canReview) throw forbidden();
        var f=new Fields(body).only("key","token","decision","note");
        String key=f.text("key",72),given=f.text("token",64),decision=f.text("decision",32),note=f.text("note",500);
        var item=report.items.stream().filter(i->i.key.equals(key) && i.token.equals(given)).findFirst()
            .orElseThrow(()->conflict("识别或复核结果已更新，请重新核对"));
        if(cleared(item,report.history)) throw conflict("此项已记录或仅作提示，请刷新");
        boolean incorrect=item.level.equals("block");
        boolean follow=key.equals("followup");
        if(follow && report.outstanding!=1) throw conflict("请先核实其余待处理项");
        if(incorrect ? !decision.equals("dismissed") && !(report.late && decision.equals("escalated") && !claim.state().equals("in_review"))
                : follow ? !decision.equals("followed")
                : !Set.of("verified","manual","explained").contains(decision))
            throw invalid("请按提示选择处理方式，确为错分材料须退回");
        var snapshot=new Snapshot(item,report.late,report.riskVersion,report.thresholdCents,report.thresholdBasis);
        store.db.update("""
            INSERT INTO campus_finance_check(school_id,revision_id,item_key,source_token,actor_id,actor_name,
                decision,note,snapshot_json) VALUES(1,?,?,?,?,?,?,?,?)
            """,claim.id(),key,given,actor.id(),actor.name(),decision,note,mapper.writeValueAsString(snapshot));
        if(follow) followups.close(claim.id(),status);
        store.audit(actor.id(),follow?"finance_followed":"finance_checked",claim.id());
    }
    /** Called after locking the revision, before advancing the approval round. */
    void approve(Claim claim,Account actor,boolean complete) {
        if(!catalog.formal(claim.ruleVersion())) return;
        if(claim.stage()==2) {
            var status=followups.sources(claim.id(),true);
            var report=view(claim,actor,status);
            if(report.outstanding>0)
                throw conflict("请完成签收单逐份核对和财务异常处置，再通过二审。需补件时可直接退回。");
            if(complete) {
                long reviewer=store.count("SELECT user_id FROM campus_assignment WHERE school_id=1 AND revision_id=? AND stage=2 AND slot=0",claim.id());
                followups.sign(claim.id(),reviewer,status);
            }
        } else if(claim.stage()>2) followups.requireSettled(claim.id());
    }
}
