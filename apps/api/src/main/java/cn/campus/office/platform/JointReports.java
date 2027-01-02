package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import static cn.campus.office.platform.JointReview.*;
import static cn.campus.office.platform.OfficeError.*;

/** Assemble a single view for the claim drawer, reviewer snapshot and risk center. No OCR on read. */
@Service
@Profile("local")
class JointReports {
    private final NamedParameterJdbcTemplate jdbc;
    private final MaterialCatalog catalog;
    private final VoucherStore vouchers;
    private final JointWorker worker;
    private final RiskCenterReports reports;
    private final ObjectMapper mapper;
    JointReports(OfficeStore store,MaterialCatalog catalog,JointWorker worker,RiskCenterReports reports,ObjectMapper mapper,VoucherStore vouchers) {
        jdbc=new NamedParameterJdbcTemplate(store.db);
        this.vouchers=vouchers; this.catalog=catalog; this.worker=worker; this.reports=reports; this.mapper=mapper;
    }
    private record Meta(String category,long amount,String date,int rule,MaterialRules rules) {}
    private record Input(long id,String name,String code,String state,String hash,Source source,String error) {}
    record SourceState(String state,boolean differentEngine) {}
    static SourceState classify(String raw,String engine,String current) {
        if(raw==null || !current.equals(engine)) {
            // The LEFT JOIN also yields an empty row when this attachment has never been processed.
            boolean incompatible="ready".equals(raw) && engine!=null && !engine.isBlank()
                && !"unavailable".equals(engine) && !"unavailable".equals(current);
            return new SourceState("not_run",incompatible);
        }
        return new SourceState("queued".equals(raw)?"running":raw,false);
    }
    private static class Batch {
        final List<Input> inputs=new ArrayList<>();
        final List<Note> history=new ArrayList<>();
        final Map<Long,Set<String>> changes=new HashMap<>();
        long edits;
        int differentEngineCount;
    }

    Result view(ClaimAccess.Claim claim) {
        return view(claim,vouchers.view(claim,null));
    }

    Result view(ClaimAccess.Claim claim,FinanceReview.Result bill) {
        long id=claim.id();
        var financial=Map.of(id,bill);
        var result=load(List.of(id),financial,reports.contracts(List.of(id)),claim.canDecide() && claim.stage()==2).get(id);
        if(result==null || result.documents().size()!=claim.attachments().size()) throw conflict("材料清单已变化，请重新读取");
        return result;
    }

    Map<Long,Result> load(List<Long> ids,Map<Long,FinanceReview.Result> financial,
                          Map<Long,List<ContractReview.Document>> contracts,boolean assigned) {
        if(ids.isEmpty()) return Map.of();
        var args=Map.of("ids",ids);
        var rules=new HashMap<Integer,MaterialRules>();
        var meta=new LinkedHashMap<Long,Meta>();
        var portions=PurchasePortions.load(jdbc,ids);
        var batches=new HashMap<Long,Batch>();
        jdbc.query("""
            SELECT c.id,c.category,c.amount_cents,c.created_at,r.version_no,r.policy_json
              FROM campus_claim_revision c JOIN campus_rule_version r ON r.school_id=c.school_id AND r.id=c.rule_version_id
             WHERE c.school_id=1 AND c.id IN (:ids)
            """,args,r->{
                int version=r.getInt(5);
                if(!rules.containsKey(version)) rules.put(version,catalog.decode(version,r.getString(6)));
                meta.put(r.getLong(1),new Meta(r.getString(2),r.getLong(3),r.getTimestamp(4).toInstant().toString(),
                    version,rules.get(version)));
                batches.put(r.getLong(1),new Batch());
            });
        jdbc.query("""
            SELECT a.revision_id,u.id,u.file_name,a.material_code,a.content_sha256,
                   j.state,j.source_json,j.engine_version,j.error_code
              FROM campus_attachment a JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key
               AND u.content_sha256=a.content_sha256
              LEFT JOIN campus_joint_source j ON j.school_id=a.school_id AND j.revision_id=a.revision_id
               AND j.attachment_id=a.id AND j.content_sha256=a.content_sha256
             WHERE a.school_id=1 AND a.revision_id IN (:ids) ORDER BY a.id
            """,args,r->{
                var hash=r.getBytes(5);
                var batch=batches.get(r.getLong(1));
                var projected=classify(r.getString(6),r.getString(8),JointWorker.VERSION);
                if(projected.differentEngine()) batch.differentEngineCount++;
                var state=projected.state();
                var value="ready".equals(state)?worker.read(r.getString(7),hash):null;
                if("ready".equals(state) && value==null) state="failed";
                batch.inputs.add(new Input(r.getLong(2),r.getString(3),r.getString(4),state,
                    HexFormat.of().formatHex(hash),value,r.getString(9)));
            });
        jdbc.query("""
            SELECT e.revision_id,u.id,e.version_no,e.changes_json FROM campus_voucher_edit e
              JOIN campus_attachment a ON a.school_id=e.school_id AND a.revision_id=e.revision_id AND a.id=e.attachment_id
              JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key
             WHERE e.school_id=1 AND e.revision_id IN (:ids) ORDER BY e.version_no
            """,args,r->{
                var batch=batches.get(r.getLong(1));
                batch.edits=r.getLong(3);
                var changed=batch.changes.computeIfAbsent(r.getLong(2),k->new LinkedHashSet<>());
                for(var d:mapper.readValue(r.getString(4),new TypeReference<List<FinanceReview.Delta>>(){}))
                    if(d.lineIndex()==null) changed.add(d.field().equals("totalCents")?"amountCents":d.field());
            });
        jdbc.query("""
            SELECT revision_id,id,actor_name,created_at,note,source_token FROM campus_joint_note
             WHERE school_id=1 AND revision_id IN (:ids) ORDER BY id DESC
            """,args,r->{
                batches.get(r.getLong(1)).history.add(new Note(r.getLong(2),r.getString(3),
                    r.getTimestamp(4).toInstant().toString(),r.getString(5),r.getString(6)));
            });
        Map<Long,Result> out=new HashMap<>();
        meta.forEach((id,m)->out.put(id,assemble(id,m,batches.get(id),financial.get(id),
            contracts.getOrDefault(id,List.of()),assigned,portions.getOrDefault(id,Map.of()))));
        return out;
    }

    private Result assemble(long id,Meta m,Batch data,FinanceReview.Result finance,
                            List<ContractReview.Document> contracts,boolean assigned,Map<Long,PurchasePortions> portions) {
        var bills=finance.documents().stream().collect(Collectors.toMap(FinanceReview.DocumentReview::id,Function.identity()));
        var agreements=contracts.stream().collect(Collectors.toMap(ContractReview.Document::id,Function.identity()));
        var first=new HashMap<String,Long>();
        var docs=new ArrayList<Document>();
        boolean running="running".equals(finance.status()) || contracts.stream().anyMatch(c->c.state().equals("running"));
        boolean missing=data.inputs.isEmpty();
        for(var file:data.inputs) {
            running|=file.state.equals("running");
            missing|=file.state.equals("not_run");
            var bill=bills.get(file.id);
            Long duplicate=first.putIfAbsent(file.hash,file.id);
            if(duplicate==null && bill!=null && "invoice".equals(bill.kind())) {
                for(var prior:docs) {
                    var other=bills.get(prior.id());
                    if(other!=null && "invoice".equals(other.kind()) &&
                        FinanceReview.sameInvoice(bill.number(),bill.invoiceCode(),other.number(),other.invoiceCode())) {
                        duplicate=other.id();
                        break;
                    }
                }
            }
            docs.add(document(file,m.rules.label(file.code),bill,agreements.get(file.id),
                List.copyOf(data.changes.getOrDefault(file.id,Set.of())),duplicate));
        }
        String status=running?"running":missing?"not_run":"ready";
        var requirements=m.rules.match(m.category,m.amount).requirements();
        var coverage=JointChecks.evaluate(m.category,m.amount,m.date,requirements,docs,portions);
        var findings="ready".equals(status)?coverage.findings():List.<Finding>of();
        // Exclude mutable UI state and note history. Include the source originals, effective corrections,
        // contract dispositions, material edition, findings and attachment order.
        var binding=List.of("joint-v1",JointWorker.VERSION,id,m.rule,m.amount,m.category,m.date,status,data.edits,
            data.inputs.stream().map(Input::hash).toList(),docs,coverage.requirements(),findings);
        var token=HexFormat.of().formatHex(OfficeStore.digest(mapper.writeValueAsString(binding).getBytes(StandardCharsets.UTF_8)));
        boolean confirmed="ready".equals(status) && data.history.stream().anyMatch(n->n.token().equals(token));
        return new Result(status,m.amount,m.rule,m.rules.name(),data.edits,token,
            assigned && "ready".equals(status) && !confirmed,confirmed,List.copyOf(data.history),List.copyOf(docs),
            coverage.requirements(),findings,data.differentEngineCount==0?null:data.differentEngineCount);
    }

    private static Document document(Input file,String label,FinanceReview.DocumentReview bill,
                             ContractReview.Document contract,List<String> corrected,Long duplicate) {
        boolean reviewed=contract!=null && contract.review()!=null;
        if(file.source==null) {
            String reason=switch(Objects.toString(file.error,"")) {
                case "document_page_limit","document_too_large" -> "材料超过 30 页或识别容量，请查阅原件。";
                case "timeout" -> "材料识别超时，可重试或查看原件。";
                case "invalid_evidence","source_changed" -> "原件或证据位置校验失败，请核对材料。";
                default -> "未能读取材料，请重试或人工核对原件。";
            };
            return new Document(file.id,file.name,file.code,label,file.state,"unknown",0,null,false,null,null,null,
                List.of(),file.state.equals("failed")?List.of(reason):List.of(),corrected,reviewed,duplicate);
        }
        var f=file.source.fields();
        var notes=new LinkedHashSet<>(f.notices());
        String kind=f.kind(),date=f.date(),buyer=f.buyer(),seller=f.seller();
        Long amount=f.amountCents();
        var proof=new ArrayList<>(f.evidence());
        if(kind.equals("invoice") || kind.equals("receipt")) {
            if(bill!=null && bill.state().equals("ready") && kind.equals(bill.kind())) {
                // An explicit clear must override even a non-null auto-extracted value.
                if(bill.totalCents()!=null || corrected.contains("amountCents")) amount=bill.totalCents();
                if(bill.date()!=null || corrected.contains("date")) date=bill.date();
                if(bill.buyer()!=null || corrected.contains("buyer")) buyer=bill.buyer();
                if(bill.seller()!=null || corrected.contains("seller")) seller=bill.seller();
                Set<String> covered=proof.stream().map(Evidence::field).collect(Collectors.toSet());
                for(var e:bill.evidence()) {
                    var field=switch(e.field()) {
                        case "购买方" -> "buyer";
                        case "销售方" -> "seller";
                        case "日期","签收日期","开票日期","验收日期" -> "date";
                        case "价税合计","合计金额" -> "amountCents";
                        default -> null;
                    };
                    if(field!=null && e.page()<=file.source.pages() && covered.add(field))
                        proof.add(new Evidence(field,e.page(),e.line(),e.box(),e.text(),e.confidence()));
                }
            } else notes.add("票据专审未能确认同类凭证，请在智能财务复核中核对。");
        }
        if(kind.equals("contract") && contract!=null) {
            var analysis=contract.analysis();
            if(analysis==null) notes.add("合同专审未取得完整条款，请核对原件及人工意见。");
            else {
                if(amount==null && !f.limit() && analysis.amountCents()!=null) {
                    amount=analysis.amountCents();
                    notes.add("采用合同专审提取的金额，请核对付款范围与原件。");
                } else if(amount!=null && analysis.amountCents()!=null && !amount.equals(analysis.amountCents()))
                    notes.add("合同专审与材料识别的金额不同，请人工核对。");
                // Party A is not necessarily the purchaser. Do not invent roles from the ordering alone.
                if(analysis.partyA()!=null && analysis.partyB()!=null && buyer!=null && seller!=null
                    && !parties(analysis.partyA(),analysis.partyB()).equals(parties(buyer,seller)))
                    notes.add("合同专审的甲乙方与交易主体不一致，请核对双方全称。");
            }
        }
        return new Document(file.id,file.name,file.code,label,file.state,kind,file.source.pages(),amount,f.limit(),
            date,buyer,seller,List.copyOf(proof),List.copyOf(notes),corrected,reviewed,duplicate);
    }
    private static List<String> parties(String a,String b) {
        return List.of(JointChecks.normalize(a),JointChecks.normalize(b)).stream().sorted().toList();
    }
}
