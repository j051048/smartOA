package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import org.springframework.util.MultiValueMap;
import cn.campus.office.platform.ContractReview.Document;
import cn.campus.office.platform.FinanceReview.Result;
import static cn.campus.office.platform.OfficeError.*;

/** Read model only. No score, correction or other signal here makes a routing decision. */
final class RiskCenter {
    static final Set<String> KINDS=Set.of("contract","finance");
    static final Set<String> LEVELS=Set.of("high","medium","low","manual");
    static final Set<String> STATUSES=Set.of("open","reviewed","corrected");

    record Query(String q,Instant start,Instant end,String kind,String level,String status,int page,int size) {
        private static int number(String value,int max) {
            if(!value.matches("[1-9][0-9]{0,8}") || Integer.parseInt(value)>max) throw invalid("请核对分页参数");
            return Integer.parseInt(value);
        }
        private static Instant date(String value,boolean nextDay) {
            if(value==null) return null;
            if(!value.matches("[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}")) throw invalid("请填写有效日期");
            try {
                return LocalDate.parse(value).plusDays(nextDay?1:0).atStartOfDay(ZoneId.of("Asia/Shanghai")).toInstant();
            } catch(DateTimeException bad) { throw invalid("请填写有效日期"); }
        }
        static Query parse(MultiValueMap<String,String> values) {
            var m=new HashMap<String,String>();
            var allowed=Set.of("q","from","to","kind","level","status","page","size");
            values.forEach((key,list)->{
                if(!allowed.contains(key) || list.size()!=1 || list.getFirst()==null)
                    throw invalid("请核对查询条件");
                m.put(key,list.getFirst());
            });
            String text=m.getOrDefault("q","").strip();
            if(text.codePointCount(0,text.length())>60 || text.indexOf(0)>=0
                || m.containsKey("kind") && !KINDS.contains(m.get("kind"))
                || m.containsKey("level") && !LEVELS.contains(m.get("level"))
                || m.containsKey("status") && !STATUSES.contains(m.get("status")))
                throw invalid("请核对查询条件");
            Instant start=date(m.get("from"),false),end=date(m.get("to"),true);
            if(start!=null && end!=null && !start.isBefore(end)) throw invalid("开始日期不能晚于结束日期");
            return new Query(text,start,end,m.get("kind"),m.get("level"),m.get("status"),
                number(m.getOrDefault("page","1"),999999999),number(m.getOrDefault("size","15"),50));
        }
        boolean accepts(Row row) {
            return (kind==null || kind.equals(row.kind)) && (level==null || level.equals(row.level))
                && (status==null || status.equals(row.status));
        }
    }

    record Revision(long id,String claimNo,int revision,String title,String unitName,String createdAt,
                    int policyVersion,long amountCents,long thresholdCents,RiskPolicies.Basis thresholdBasis) {
        Revision(long id,String claimNo,int revision,String title,String unitName,String createdAt,
                 int policyVersion,long amountCents,long thresholdCents) {
            this(id,claimNo,revision,title,unitName,createdAt,policyVersion,amountCents,thresholdCents,RiskPolicies.Basis.unit_price);
        }
        RiskCenterReports.Input finance() { return new RiskCenterReports.Input(id,claimNo,amountCents,thresholdCents,thresholdBasis); }
    }
    record Signal(String kind,String code,String level,String status,String message,Long attachmentId,Integer page) {}
    record Entry(Signal signal,String reviewNote,boolean historical) {}
    record Row(String key,long revisionId,String claimNo,int revision,String title,String unitName,
               String createdAt,String kind,String code,String label,String level,String status,
               String message,int policyVersion,Long attachmentId,Integer page,boolean historical) {}
    record Feedback(long id,String action,String note,String actor,String createdAt) {}
    record Detail(Row record,List<Feedback> history,String reviewNote) {}
    record Change(long baseId,String action,String note) {
        static Change parse(Map<String,Object> data) {
            var fields=new Fields(data).only("baseId","action","note");
            Object raw=data.get("baseId");
            if(!(raw instanceof Integer || raw instanceof Long) || ((Number)raw).longValue()<0) throw invalid("请核对反馈版本");
            String action=fields.text("action",16);
            if(!Set.of("correct","dismiss","confirm","withdraw").contains(action)) throw invalid("请选择有效的纠错方式");
            return new Change(((Number)raw).longValue(),action,fields.text("note",500));
        }
        void check(Feedback last,boolean historical) {
            if(baseId!=(last==null?0:last.id)) throw conflict("纠错记录已更新，请重新读取后再提交");
            if(action.equals("withdraw")) {
                if(last==null || last.action.equals("withdraw")) throw conflict("没有可以撤回的反馈");
            } else if(historical) throw conflict("原识别结果已经更新，仅可撤回历史反馈");
        }
    }
    record Top(String kind,String code,String label,int count) {}
    record Center(int total,int page,int size,int claims,Map<String,Integer> levels,Map<String,Integer> kinds,
                  Map<String,Integer> statuses,List<Top> top,List<Row> rows) {}

    // Only approved, fixed labels can reach administrator aggregates. Never use extracted text.
    private static final Map<String,String> LABELS=Map.ofEntries(
        Map.entry("joint_missing","材料缺件"),Map.entry("joint_kind","申报与原件不符"),
        Map.entry("joint_duplicate","重复材料"),Map.entry("joint_incomplete","材料待核验"),
        Map.entry("joint_amount","跨材料金额差异"),Map.entry("joint_limit","超出审批上限"),
        Map.entry("joint_date","业务日期异常"),Map.entry("joint_party","交易主体差异"),
        Map.entry("joint_contract","合同待处置"),
        Map.entry("imbalance","权责不对等"),Map.entry("exemption","免责与责任限制"),
        Map.entry("payment","付款期限与滞纳金"),Map.entry("acceptance","付款与验收衔接"),
        Map.entry("warranty","质保期限"),Map.entry("jurisdiction","争议管辖"),
        Map.entry("not_run","尚未识别"),Map.entry("running","正在识别"),Map.entry("recognition_failed","识别失败"),
        Map.entry("unit_price_at_or_above_limit","单价预警"),Map.entry("history_incomplete","查重范围有限"),
        Map.entry("line_amount_at_or_above_limit","行合计预警"),
        Map.entry("duplicate_file","原件重复"),Map.entry("duplicate_invoice","票号重复"),Map.entry("duplicate_text","文本重复"),
        Map.entry("missing_unit_price","单价缺失"),Map.entry("quantity_mismatch","数量不一致"),
        Map.entry("item_names_differ","品名差异"),Map.entry("missing_total","金额缺失"),
        Map.entry("invoice_number_format","票号格式"),Map.entry("incomplete_totals","合计待核对"),
        Map.entry("invoice_amount_mismatch","发票与报账金额不符"),Map.entry("receipt_amount_mismatch","签收与报账金额不符"),
        Map.entry("document_amount_mismatch","发票与签收不符"),Map.entry("no_documents","无有效票据"),
        Map.entry("ambiguous_amount","金额不明确"),Map.entry("ambiguous_number","号码不明确"),
        Map.entry("missing_evidence","原文缺失"),Map.entry("abnormal_invoice","异常票据"),
        Map.entry("too_many_rows","明细超限"),Map.entry("incomplete_row","明细不完整"),
        Map.entry("price_precision","单价精度"),Map.entry("line_amount_mismatch","行金额不符"),
        Map.entry("line_tax_mismatch","行税额不符"),Map.entry("low_confidence","低置信度"),
        Map.entry("ambiguous_metadata","票面信息有歧义"),Map.entry("invalid_date","票面日期异常"),
        Map.entry("missing_line_tax","明细税额缺失"),Map.entry("missing_quantity","数量缺失"),
        Map.entry("missing_line_amount","行金额缺失"),
        Map.entry("ocr_joined_columns","列识别异常"),Map.entry("missing_number","票号缺失"),
        Map.entry("missing_rows","明细缺失"),Map.entry("missing_tax","税额缺失"),
        Map.entry("tax_sum_mismatch","价税合计不符"),Map.entry("lines_tax_mismatch","明细税额不符"),
        Map.entry("lines_total_mismatch","明细总额不符"),Map.entry("mixed_documents","混合材料"),
        Map.entry("unknown_kind","票据类型不明"),Map.entry("kind_mismatch","材料类型不符"),
        Map.entry("other","其他核对项"));

    static Row row(Revision rev,String key,Entry entry,String action) {
        var s=entry.signal;
        String status=switch(Objects.toString(action,"")) {
            case "correct","dismiss" -> "corrected";
            case "confirm" -> "reviewed";
            default -> s.status;
        };
        String code=LABELS.containsKey(s.code)?s.code:"other";
        return new Row(key,rev.id,rev.claimNo,rev.revision,rev.title,rev.unitName,rev.createdAt,
            s.kind,code,LABELS.get(code),s.level,status,s.message,rev.policyVersion,s.attachmentId,s.page,entry.historical);
    }

    // Adapted from nexus-ai-kuaiji accounting/review_risk.py (e2d7249e6e35):
    // deterministic reasons and version, deduplicated within each source and page.
    // nexus-ai-command services/artifact_feedback_service.py (9b9416783d2e):
    // bind human feedback to evidence, never auto-apply it to rules or source data.
    private static void add(Map<String,Entry> entries,Revision rev,Signal s,String reviewNote,String origin) {
        // Review and feedback status deliberately excluded: they cannot change the evidence identity.
        String seed=String.join("\0","1",Long.toString(rev.id),Integer.toString(rev.policyVersion),s.kind,s.code,
            s.level,s.message,String.valueOf(s.attachmentId),String.valueOf(s.page),origin);
        String key=rev.id+"-"+HexFormat.of().formatHex(OfficeStore.digest(seed.getBytes(StandardCharsets.UTF_8)));
        entries.putIfAbsent(key,new Entry(s,reviewNote,false));
    }
    static long revision(String key) {
        if(!key.matches("[1-9][0-9]{0,18}-[a-f0-9]{64}")) throw invalid("风险记录编号无效");
        try { return Long.parseLong(key.substring(0,key.indexOf('-'))); }
        catch(NumberFormatException e) { throw invalid("风险记录编号无效"); }
    }
    static Map<String,Entry> entries(Revision rev,Result result,List<Document> contracts) {
        var entries=new LinkedHashMap<String,Entry>();
        for(var doc:contracts) {
            var review=doc.review();
            String state=review==null?"open":"reviewed";
            String note=review==null?null:review.summary();
            String origin=doc.taskId()+"/"+doc.attempt();
            if(doc.analysis()==null) {
                var code=doc.state().equals("failed")?"recognition_failed":doc.state();
                String reason=doc.error()!=null?doc.error():doc.state().equals("running")?"正在识别合同。":"合同尚未识别。";
                add(entries,rev,new Signal("contract",code,"manual",state,reason,doc.id(),null),note,origin);
                continue;
            }
            for(var finding:doc.analysis().findings()) {
                String original=state,opinion=note;
                if(review!=null) for(var decision:review.decisions()) if(decision.code().equals(finding.code())) {
                    if(!decision.decision().equals("confirmed")) original="corrected";
                    String label=switch(decision.decision()) {
                        case "corrected" -> "纠正";
                        case "dismissed" -> "排除";
                        default -> "确认";
                    };
                    opinion=label+(decision.note().isBlank()?"":" · "+decision.note())+"\n"+note;
                }
                var evidence=finding.evidence();
                add(entries,rev,new Signal("contract",finding.code(),finding.level(),original,finding.reason(),
                    doc.id(),evidence.isEmpty()?null:evidence.getFirst().page()),opinion,origin);
            }
        }
        if(result!=null) {
            for(var issue:result.issues())
                add(entries,rev,new Signal("finance",issue.code(),issue.level().equals("warning")?"high":"manual",
                    "open",issue.message(),issue.attachmentId(),issue.page()),null,FinanceWorker.VERSION);
            for(var doc:result.documents()) {
                if(!Set.of("running","not_run").contains(doc.state()) || !FinanceWorker.eligible(doc.declared())) continue;
                add(entries,rev,new Signal("finance",doc.state(),"manual","open",
                    doc.state().equals("running")?"正在识别票据。":"票据尚未识别。",doc.id(),null),null,FinanceWorker.VERSION);
            }
        }
        return entries;
    }

    static void joint(Map<String,Entry> entries,Revision revision,JointReview.Result result) {
        if(result==null || !result.status().equals("ready")) return;
        var note=result.history().stream().filter(n->n.token().equals(result.token())).findFirst().orElse(null);
        for(var issue:result.findings()) {
            Long id=issue.attachments().isEmpty()?null:issue.attachments().getFirst();
            Integer page=result.documents().stream().filter(d->Objects.equals(id,d.id())).flatMap(d->d.evidence().stream())
                .filter(e->e.field().equals(issue.field())).map(JointReview.Evidence::page).findFirst().orElse(null);
            add(entries,revision,new Signal("finance",issue.code(),issue.level(),note==null?"open":"reviewed",
                "联合审核 · "+issue.message(),id,page),note==null?null:note.note(),
                result.token()+"/"+issue.group()+"/"+issue.attachments());
        }
    }

    /** Keep only the requested page, even for a large aggregation. */
    static class Tally {
        private final Query query;
        private final boolean anonymous;
        private final Map<String,Integer> levels=zeros(LEVELS),statuses=zeros(STATUSES),kinds=zeros(KINDS);
        private record Group(String kind,String code,String label) {}
        private final Map<Group,Integer> groups=new HashMap<>();
        private final List<Row> rows=new ArrayList<>();
        private long previous;
        private int count,claims;

        Tally(Query query,boolean anonymous) { this.query=query; this.anonymous=anonymous; }
        private static Map<String,Integer> zeros(Set<String> keys) {
            Map<String,Integer> output=new HashMap<>();
            for(var key:keys) output.put(key,0);
            return output;
        }
        void accept(Row row) {
            if(!query.accepts(row)) return;
            if(previous!=row.revisionId) { claims++; previous=row.revisionId; }
            levels.merge(row.level,1,Integer::sum);
            statuses.merge(row.status,1,Integer::sum);
            kinds.merge(row.kind,1,Integer::sum);
            groups.merge(new Group(row.kind,row.code,row.label),1,Integer::sum);
            if(!anonymous && count>=(long)(query.page-1)*query.size && rows.size()<query.size) rows.add(row);
            count++;
        }
        Center finish() {
            var top=groups.entrySet().stream().map(e->new Top(e.getKey().kind,e.getKey().code,e.getKey().label,e.getValue()))
                .sorted(Comparator.comparingInt(Top::count).reversed().thenComparing(Top::kind).thenComparing(Top::code))
                .limit(6).toList();
            return new Center(count,query.page,query.size,claims,levels,kinds,statuses,top,List.copyOf(rows));
        }
    }
}
