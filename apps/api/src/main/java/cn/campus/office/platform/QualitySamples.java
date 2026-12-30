package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Service;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.*;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.ai.CampusAiGateway;
import cn.campus.office.ai.CampusAiProvider.*;
import static cn.campus.office.ai.CampusAiProvider.Field.*;
import static cn.campus.office.ai.CampusAiProvider.Fact.*;
import static cn.campus.office.platform.OfficeError.*;

/** Like Nexus artifact_feedback_service and review_risk: project evidence, never copy
 * source text or promote a correction to a gold answer without human validation. */
@Service @Profile("local")
class QualitySamples {
    private static final org.slf4j.Logger LOG=org.slf4j.LoggerFactory.getLogger(QualitySamples.class);
    static final int MAX_ACTIVE=48;
    private static final Map<String,Set<Field>> FIELDS=Map.of(
        "guide",Set.of(CATEGORY,MATERIAL,APPROVAL,INVOICE,RECEIPT,CONTRACT,BUDGET),
        "contract",Set.of(PARTY,AMOUNT,PAYMENT_TERMS,ACCEPTANCE,DEADLINE,LIABILITY,CONTRACT,QUALITY),
        "voucher",Set.of(AMOUNT,DATE,PARTY,MATERIAL,SIGNATURE,INVOICE,RECEIPT,QUALITY),
        "supplement",Set.of(MATERIAL,APPROVAL,INVOICE,RECEIPT,CONTRACT,AMOUNT,DATE,PARTY,SIGNATURE));
    private static final Map<String,Task> TASKS=Map.of("guide",Task.CLAIM_GUIDE,"contract",Task.CONTRACT,
        "voucher",Task.INVOICE,"supplement",Task.SUPPLEMENT);

    record Sample(long id,String source,String scene,Request request,Field field,Boolean expected,boolean active,long version) {
        Sample {
            if(!FIELDS.getOrDefault(scene,Set.of()).contains(field) || !request.facts().keySet().equals(Set.of(field))
                || TASKS.get(scene)!=request.task() && !(scene.equals("voucher") && request.task()==Task.RECEIPT)
                || active && expected==null || !CampusAiGateway.trustedEvidence(request))
                throw invalid("请核对评测场景、字段及证据");
        }
        String inputKey() {
            return scene+"/"+request.task()+"/"+field+"/"+request.facts().get(field)+"/"
                +String.join(",",request.signals().getOrDefault(field,List.of()));
        }
        String key() { return ModelSettings.digest(source+"/"+inputKey()); }
    }

    record Dataset(String digest,List<Sample> samples) {
        Dataset { samples=List.copyOf(samples); }
        List<Sample> active() { return samples.stream().filter(Sample::active).toList(); }
    }
    private static Request input(Task task,Field field,Fact fact,List<String> signals) {
        return new Request(task,Map.of(field,fact),signals.isEmpty()?Map.of():Map.of(field,List.copyOf(signals)));
    }
    private static Sample seed(int id,String scene,Field field,Fact fact,boolean expected,String... signals) {
        return new Sample(id,"builtin",scene,input(TASKS.get(scene),field,fact,List.of(signals)),field,expected,true,1);
    }
    static final List<Sample> STANDARD=List.of(
        seed(1,"guide",APPROVAL,MISSING,true,"missing_application_a"),
        seed(2,"guide",INVOICE,REQUIRED,false,"count_met"),
        seed(3,"contract",PAYMENT_TERMS,HIGH_RISK,true,"payment","school_a","advance_payment"),
        seed(4,"contract",CONTRACT,REQUIRED,false,"jurisdiction","school_a","low_attention"),
        seed(5,"voucher",AMOUNT,CONFLICT,true,"invoice_amount_mismatch"),
        seed(6,"voucher",INVOICE,REQUIRED,false,"manual_check"),
        seed(7,"supplement",RECEIPT,MISSING,true,"missing_receipt"),
        seed(8,"supplement",CONTRACT,REQUIRED,false,"manual_check"),
        new Sample(9,"builtin","voucher",input(Task.RECEIPT,SIGNATURE,WARNING,List.of("verify_signature")),SIGNATURE,true,true,1),
        new Sample(10,"builtin","voucher",input(Task.RECEIPT,RECEIPT,REQUIRED,List.of("manual_check")),RECEIPT,false,true,1));

    private final OfficeStore store;
    private final ObjectMapper mapper;
    private final TransactionTemplate capture;
    QualitySamples(OfficeStore store,ObjectMapper mapper,TransactionTemplate template) {
        this.store=store; this.mapper=mapper;
        capture=new TransactionTemplate(template.getTransactionManager());
        capture.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        capture.setTimeout(3);
    }

    static Dataset snapshot(List<Sample> samples) {
        var keys=new HashSet<String>();
        var signature=new StringBuilder("quality-v1");
        for(var s:samples.stream().filter(Sample::active).sorted(Comparator.comparingLong(Sample::id)).toList()) {
            if(!keys.add(s.inputKey())) throw conflict("已有相同证据的有效样本，请先核对原标签");
            if(keys.size()>MAX_ACTIVE) throw conflict("有效样本最多 48 份，请先停用其他样本");
            signature.append('\n').append(s.id()).append('/').append(s.version()).append('/').append(s.inputKey())
                .append('/').append(s.expected());
        }
        return new Dataset(ModelSettings.digest(signature.toString()),samples);
    }

    private static final String SELECT="""
        SELECT id,sample_source,scene,request_json,field_code,expected,active,version_no
        FROM campus_quality_sample WHERE school_id=1 AND
        """;
    Dataset read() {
        RowMapper<Sample> row=(r,n)->new Sample(r.getLong(1),r.getString(2),r.getString(3),
            mapper.readValue(r.getString(4),Request.class),Field.valueOf(r.getString(5)),
            r.getObject(6)==null?null:r.getBoolean(6),r.getBoolean(7),r.getLong(8));
        var all=new ArrayList<>(STANDARD);
        all.addAll(store.db.query(SELECT+" (active OR version_no>1) ORDER BY id",row));
        all.addAll(store.db.query(SELECT+" NOT active AND version_no=1 ORDER BY id DESC LIMIT 100",row));
        return snapshot(all);
    }

    static Sample custom(Fields f) {
        f.only("scene","field","fact","expected");
        var scene=f.text("scene",16);
        try {
            var field=Field.valueOf(f.text("field",32));
            var fact=Fact.valueOf(f.text("fact",16));
            if(!FIELDS.getOrDefault(scene,Set.of()).contains(field)) throw invalid("该场景不支持此字段");
            var task=scene.equals("voucher") && (field==RECEIPT || field==SIGNATURE)?Task.RECEIPT:TASKS.get(scene);
            return new Sample(0,"manual",scene,input(task,field,fact,List.of()),field,f.flag("expected"),true,1);
        } catch(IllegalArgumentException unknown) { throw invalid("请选择有效的评测字段与事实"); }
    }

    // The admin API holds the school row lock. Recheck both the individual version and the entire active set.
    void edit(OfficeStore.Account actor,Map<String,Object> body) {
        ModelSettings.requireAdmin(actor);
        var f=new Fields(body);
        var all=new ArrayList<>(read().samples());
        if(!body.containsKey("id")) {
            var next=custom(f);
            if(all.stream().anyMatch(s->s.key().equals(next.key()))) throw conflict("该样本已存在，请在列表中修改或重新启用");
            all.add(next);
            snapshot(all);
            insert(next,actor.id());
            store.audit(actor.id(),"quality_sample_add",store.insertedId());
            return;
        }
        f.only("id","version","active","expected");
        long id=f.id("id"),version=f.id("version");
        if(id<100) throw invalid("内置标准样本只读");
        var old=all.stream().filter(s->s.id()==id).findFirst().orElseThrow(OfficeError::missing);
        if(old.version()!=version) throw conflict("样本已更新，请刷新后核对");
        boolean active=f.flag("active");
        Boolean expected=!active && old.expected()==null && body.containsKey("expected") && body.get("expected")==null
            ?null:Boolean.valueOf(f.flag("expected"));
        if(old.active()==active && Objects.equals(old.expected(),expected) && !(version==1 && expected==null)) return;
        all.remove(old);
        all.add(new Sample(id,old.source(),old.scene(),old.request(),old.field(),expected,active,version+1));
        snapshot(all);
        if(store.db.update("""
            UPDATE campus_quality_sample SET expected=?,active=?,actor_id=?,version_no=version_no+1
            WHERE school_id=1 AND id=? AND version_no=?
            """,expected,active,actor.id(),id,version)!=1) throw conflict("样本已更新，请刷新后核对");
        store.audit(actor.id(),active?"quality_sample_label":"quality_sample_stop",id);
    }

    private void insert(Sample s,long actor) {
        store.db.update("""
            INSERT INTO campus_quality_sample
                (school_id,sample_source,source_key,scene,request_json,field_code,expected,active,actor_id)
            VALUES(1,?,?,?,?,?,?,?,?)
            """+(s.active()?"":" ON DUPLICATE KEY UPDATE id=id"),s.source(),s.key(),s.scene(),
            mapper.writeValueAsString(s.request()),s.field().name(),s.expected(),s.active(),actor);
    }

    // Keep the source correction independent of optional sample collection. Never pre-label
    // an answer from an entire-document rating or from the model's original classification.
    void collect(long actor,java.util.function.Supplier<List<Sample>> project) {
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override public void afterCommit() {
                try {
                    var rows=project.get().stream().distinct().sorted(Comparator.comparing(Sample::key)).toList();
                    if(!rows.isEmpty()) capture.executeWithoutResult(t->rows.forEach(row->insert(row,actor)));
                } catch(RuntimeException unavailable) {
                    LOG.warn("event=quality_candidate_unavailable");
                }
            }
        });
    }

    private static Sample pending(String source,String scene,Task task,Field field,Fact fact,List<String> signals) {
        return new Sample(0,source,scene,input(task,field,fact,signals),field,null,false,1);
    }

    static List<Sample> advice(AdvicePlan plan) {
        if(plan.scene().equals("guide") || plan.revision().contains("/returned/")) return List.of();
        var input=plan.project();
        return input.facts().entrySet().stream().map(e->pending("advice",plan.scene(),plan.task(),e.getKey(),
            e.getValue(),input.signals().getOrDefault(e.getKey(),List.of()))).toList();
    }

    static List<Sample> voucher(String kind,List<FinanceReview.Delta> changes) {
        var task="receipt".equals(kind)?Task.RECEIPT:Task.INVOICE;
        return changes.stream().map(delta->switch(delta.field()) {
            case "invoiceCode","number" -> task==Task.RECEIPT?RECEIPT:INVOICE;
            case "date" -> DATE;
            case "buyer","seller" -> PARTY;
            case "name","addLine","deleteLine" -> MATERIAL;
            default -> AMOUNT;
        }).distinct().map(field->pending("voucher","voucher",task,field,REQUIRED,List.of("manual_correction"))).toList();
    }

    static List<Sample> contract(ContractReview.Document doc,long cents) {
        if(doc.review()==null || doc.review().manual()) return List.of();
        var corrected=new HashSet<String>();
        for(var d:doc.review().decisions()) if(Set.of("dismissed","corrected").contains(d.decision())) corrected.add(d.code());
        if(corrected.isEmpty()) return List.of();
        return AdviceEvidence.contract(doc,cents,false).stream()
            .filter(h->!h.signals().isEmpty() && corrected.contains(h.signals().getFirst()))
            .map(h->pending("risk","contract",Task.CONTRACT,h.field(),h.fact(),h.signals())).toList();
    }

    static Sample risk(String kind,String code,String level) {
        boolean contract="contract".equals(kind);
        boolean joint=code.startsWith("joint_");
        String scene=contract?"contract":joint?"supplement":"voucher";
        var task=TASKS.get(scene);
        Field field=switch(code) {
            case "payment" -> PAYMENT_TERMS;
            case "acceptance" -> ACCEPTANCE;
            case "exemption","imbalance" -> LIABILITY;
            case "warranty" -> DEADLINE;
            case "jurisdiction","joint_contract" -> CONTRACT;
            case "joint_party" -> PARTY;
            case "joint_date","invalid_date","ambiguous_metadata" -> DATE;
            case "joint_amount","joint_limit","unit_price_at_or_above_limit","line_amount_at_or_above_limit",
                 "invoice_amount_mismatch","receipt_amount_mismatch","document_amount_mismatch","ambiguous_amount",
                 "missing_total","missing_tax","missing_unit_price","incomplete_totals","price_precision",
                 "tax_sum_mismatch","line_tax_mismatch","line_amount_mismatch","lines_tax_mismatch",
                 "lines_total_mismatch","missing_line_amount" -> AMOUNT;
            case "duplicate_invoice","invoice_number_format","missing_number","ambiguous_number",
                 "history_incomplete","abnormal_invoice" -> INVOICE;
            case "quantity_mismatch","item_names_differ" -> RECEIPT;
            case "duplicate_file","duplicate_text","mixed_documents","unknown_kind","kind_mismatch" -> MATERIAL;
            default -> joint?MATERIAL:QUALITY;
        };
        if(!contract && !joint && (field==RECEIPT || code.equals("receipt_amount_mismatch"))) task=Task.RECEIPT;
        Fact fact=switch(level) {
            case "high" -> contract?HIGH_RISK:WARNING;
            case "medium" -> WARNING;
            case "low" -> REQUIRED;
            default -> UNCERTAIN;
        };
        // The risk center can have historical or unavailable signals. Only the gateway's
        // approved codes are kept; no message, reason, original value or record identifier.
        var signals=List.of("manual_check");
        if(code.matches("[a-z][a-z0-9_]{0,47}") && CampusAiGateway.trustedEvidence(input(task,field,fact,List.of(code))))
            signals=List.of(code);
        return pending("risk",scene,task,field,fact,signals);
    }
}
