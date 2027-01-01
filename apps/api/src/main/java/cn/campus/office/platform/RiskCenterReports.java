package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.FinanceReview.*;
import cn.campus.office.platform.ContractReview.*;

/** Batch projections shared by the original, authorized claim reports and the risk center.
 * Callers supply only authorized revision IDs. No original PDF or image is loaded here. */
@Service
@Profile("local")
class RiskCenterReports {
    private final NamedParameterJdbcTemplate jdbc;
    private final ObjectMapper mapper;

    RiskCenterReports(OfficeStore store,ObjectMapper mapper) {
        jdbc=new NamedParameterJdbcTemplate(store.db);
        this.mapper=mapper;
    }

    record Input(long id,String claimNo,long amount,long threshold,RiskPolicies.Basis basis) {}
    record Trial(long attachment,long upload,Facts facts) {}

    // Treat unreadable worker output as unavailable. Never invent coordinates from a new OCR run.
    static Facts facts(ObjectMapper mapper,String json,boolean edited) {
        if(json==null) return null;
        try {
            var value=mapper.readValue(json,Facts.class);
            return value!=null && (edited?value.validEdited():value.valid())?value:null;
        } catch(tools.jackson.core.JacksonException invalid) { return null; }
    }
    static Analysis analysis(ObjectMapper mapper,String json,int pages) {
        if(json==null) return null;
        try {
            var value=mapper.readValue(json,Analysis.class);
            return value!=null && value.valid(pages)?value:null;
        } catch(tools.jackson.core.JacksonException | NullPointerException invalid) { return null; }
    }
    // A saved correction only belongs to this submission's source. Never put it into the shared OCR cache.
    static final String LATEST="""
        LEFT JOIN campus_voucher_edit e ON e.school_id=q.school_id AND e.attachment_id=q.attachment_id
          AND e.revision_id=q.revision_id AND e.engine_version=q.engine_version AND e.content_sha256=q.content_sha256
          AND e.version_no=(SELECT MAX(x.version_no) FROM campus_voucher_edit x
                            WHERE x.school_id=q.school_id AND x.attachment_id=q.attachment_id)
        """;

    Map<Long,Result> finance(Collection<Input> inputs) {
        return finance(inputs,null);
    }
    Map<Long,Result> finance(Collection<Input> inputs,Trial trial) {
        return finance(inputs,trial,contexts(inputs,trial));
    }

    // Cross-document flags must stay live even when the document's own evidence did not change.
    Map<Long,List<Issue>> contexts(Collection<Input> inputs,Trial trial) {
        if(inputs.isEmpty()) return Map.of();
        var comparisons=duplicates(inputs.stream().map(Input::id).toList(),trial);
        // Two distinct numbers suffice to decide whether there is an incomplete OTHER claim.
        var incomplete=jdbc.queryForList("""
            SELECT DISTINCT h.claim_no FROM campus_claim_revision h
            JOIN campus_attachment t ON t.school_id=h.school_id AND t.revision_id=h.id
            LEFT JOIN campus_finance_review p ON p.school_id=t.school_id AND p.attachment_id=t.id
            WHERE h.school_id=1 AND h.state IN ('in_review','approved')
              AND (p.state IS NULL OR p.state NOT IN ('ready','skipped') OR
                  (p.engine_version<>:engine AND NOT EXISTS (SELECT 1 FROM campus_voucher_edit e
                      WHERE e.school_id=p.school_id AND e.attachment_id=p.attachment_id)))
            LIMIT 2
            """,Map.of("engine",FinanceWorker.VERSION),String.class);
        var results=new HashMap<Long,List<Issue>>();
        for(var input:inputs) {
            var issues=new ArrayList<>(comparisons.getOrDefault(input.id,Set.of()));
            if(incomplete.stream().anyMatch(other->!input.claimNo.equals(other)))
                issues.add(new Issue("history_incomplete","manual_review",
                    "部分历史或在审凭证尚未完成识别，已比对原件，号码和文字查重范围有限。",null,null));
            results.put(input.id,List.copyOf(issues));
        }
        return results;
    }

    Map<Long,Result> finance(Collection<Input> inputs,Trial trial,Map<Long,List<Issue>> contexts) {
        var ids=inputs.stream().map(Input::id).toList();
        if(ids.isEmpty()) return Map.of();
        var sources=new HashMap<Long,List<Source>>();
        jdbc.query("""
            SELECT f.id,f.file_name,t.material_code,q.state,q.error_code,COALESCE(e.created_at,q.updated_at),
                   q.cached,COALESCE(e.effective_json,q.result_json),q.engine_version,t.revision_id,e.version_no,
                   JSON_UNQUOTE(JSON_EXTRACT(j.source_json,'$.fields.kind')),HEX(t.content_sha256)
            FROM campus_attachment t JOIN campus_upload f ON f.school_id=t.school_id AND f.object_key=t.object_key
            LEFT JOIN campus_finance_review q ON q.school_id=t.school_id AND q.attachment_id=t.id
                AND q.revision_id=t.revision_id AND q.content_sha256=t.content_sha256 AND q.material_code=t.material_code
            """+LATEST+"""
            LEFT JOIN campus_joint_source j ON j.school_id=t.school_id AND j.attachment_id=t.id
                AND j.revision_id=t.revision_id AND j.content_sha256=t.content_sha256 AND j.state='ready'
                AND t.material_code='voucher' AND j.engine_version=:jointVersion
            WHERE t.school_id=1 AND t.revision_id IN (:ids) ORDER BY t.id
            """,Map.of("ids",ids,"jointVersion",JointWorker.VERSION),rs->{
                String state=rs.getString(4);
                if(state==null || rs.getObject(11)==null && !FinanceWorker.VERSION.equals(rs.getString(9))) state="not_run";
                if("queued".equals(state)) state="running";
                var time=rs.getTimestamp(6);
                Facts facts=null;
                if("ready".equals(state)) {
                    facts=trial!=null && trial.upload==rs.getLong(1)
                        ?(trial.facts!=null && trial.facts.validEdited()?trial.facts:null)
                        :facts(mapper,rs.getString(8),rs.getObject(11)!=null);
                    if(facts==null) state="failed";
                    // A generic checklist may contain approvals and minutes as well as bills.
                    // Exclude only positive supplemental identification, never mixed or corrected tickets.
                    else if(facts.kind().equals("unknown") && rs.getObject(11)==null
                        && Set.of("approval","minutes").contains(Objects.toString(rs.getString(12),""))
                        && facts.issues().stream().noneMatch(n->n.code().equals("mixed_documents"))) {
                        state="skipped"; facts=null;
                    }
                }
                sources.computeIfAbsent(rs.getLong(10),k->new ArrayList<>()).add(
                    new Source(rs.getLong(1),rs.getString(2),rs.getString(3),state,rs.getString(5),
                        time==null?null:time.toInstant(),rs.getBoolean(7),facts,rs.getString(13)));
            });
        var portions=PurchasePortions.load(jdbc,ids);
        var results=new HashMap<Long,Result>();
        for(var input:inputs) {
            var issues=contexts.get(input.id);
            results.put(input.id,FinanceReview.evaluate(input.amount,input.threshold,input.basis,
                sources.getOrDefault(input.id,List.of()),issues,portions.getOrDefault(input.id,Map.of())));
        }
        return results;
    }

    // Don't return the matched claim's number, party or amount. Only expose the type of overlap.
    private Map<Long,Set<Issue>> duplicates(List<Long> ids,Trial trial) {
        var found=new HashMap<Long,Set<Issue>>();
        var params=new HashMap<String,Object>();
        params.put("engine",FinanceWorker.VERSION); params.put("ids",ids);
        params.put("target",trial==null?0L:trial.attachment);
        params.put("invoice",trial==null?null:trial.facts.invoiceNumber());
        params.put("code",trial==null?null:trial.facts.invoiceCode());
        // Bulk reads find potential matches by indexed source bytes, OCR digest and raw/edited
        // numbers. Always recheck the effective values below, including stale edited numbers.
        // Single-document reads also support unsaved trial identifiers that are not in the DB.
        boolean bulk=trial==null;
        String pairs=bulk?"""
            , source_rows AS (
                SELECT DISTINCT t.id,t.content_sha256,q.text_digest,q.invoice_number
                FROM campus_attachment t LEFT JOIN effective q ON q.school_id=t.school_id AND q.attachment_id=t.id
                WHERE t.school_id=1 AND t.revision_id IN (:ids)
            ), possible AS (
                SELECT s.id,o.id AS other_id FROM source_rows s
                JOIN campus_attachment o ON o.school_id=1 AND o.content_sha256=s.content_sha256 AND o.id<>s.id
                UNION
                SELECT s.id,p.attachment_id FROM source_rows s
                JOIN campus_finance_review p ON p.school_id=1 AND p.text_digest=s.text_digest AND p.attachment_id<>s.id
                UNION
                SELECT s.id,p.attachment_id FROM source_rows s
                JOIN campus_finance_review p ON p.school_id=1 AND p.invoice_number=s.invoice_number AND p.attachment_id<>s.id
                UNION
                SELECT s.id,p.attachment_id FROM source_rows s
                JOIN campus_voucher_edit p ON p.school_id=1 AND p.invoice_number=s.invoice_number AND p.attachment_id<>s.id
            )
            """:"";
        String matches=bulk?"""
              JOIN possible pair ON pair.id=t.id
              JOIN campus_attachment o ON o.school_id=t.school_id AND o.id=pair.other_id
              JOIN campus_claim_revision h ON h.school_id=o.school_id AND h.id=o.revision_id
                   AND (h.id=c.id OR (h.claim_no<>c.claim_no AND h.state IN ('in_review','approved')))
            """:"""
              JOIN campus_claim_revision h ON h.school_id=c.school_id
                   AND (h.id=c.id OR (h.claim_no<>c.claim_no AND h.state IN ('in_review','approved')))
              JOIN campus_attachment o ON o.school_id=h.school_id AND o.revision_id=h.id AND o.id<>t.id
            """;
        jdbc.query("""
            WITH effective AS (
                SELECT q.school_id,q.attachment_id,q.text_digest,
                    CASE WHEN q.attachment_id=:target THEN :invoice
                         WHEN e.version_no IS NOT NULL THEN e.invoice_number ELSE q.invoice_number END invoice_number,
                    CASE WHEN q.attachment_id=:target THEN :code
                         WHEN e.version_no IS NOT NULL THEN e.invoice_code ELSE q.invoice_code END invoice_code
                FROM campus_finance_review q
            """+LATEST+"""
                WHERE q.school_id=1 AND q.state='ready' AND (q.engine_version=:engine OR e.version_no IS NOT NULL)
            )
            """+pairs+"""
            SELECT """+(bulk?" /*+ JOIN_PREFIX(pair,t) */ ":" ")+"""
                   u.id,c.id=h.id AS same_revision,t.content_sha256=o.content_sha256 AS same_bytes,
                   q.invoice_number IS NOT NULL AND q.invoice_number=p.invoice_number AND
                   (LENGTH(q.invoice_number)=20 OR q.invoice_code IS NULL OR p.invoice_code IS NULL OR q.invoice_code=p.invoice_code) AS same_invoice,c.id
              FROM campus_claim_revision c
              JOIN campus_attachment t ON t.school_id=c.school_id AND t.revision_id=c.id
              JOIN campus_upload u ON u.school_id=t.school_id AND u.object_key=t.object_key
              LEFT JOIN effective q ON q.school_id=t.school_id AND q.attachment_id=t.id
            """+matches+"""
              LEFT JOIN effective p ON p.school_id=o.school_id AND p.attachment_id=o.id
             WHERE c.school_id=1 AND c.id IN (:ids) AND (
                  t.content_sha256=o.content_sha256 OR q.text_digest=p.text_digest OR (
                  q.invoice_number=p.invoice_number AND
                  (LENGTH(q.invoice_number)=20 OR q.invoice_code IS NULL OR p.invoice_code IS NULL OR q.invoice_code=p.invoice_code)))
             AND NOT (c.id<>h.id AND t.object_key=o.object_key AND t.content_sha256=o.content_sha256
               AND q.invoice_number IS NULL AND p.invoice_number IS NULL
               AND EXISTS (
                 SELECT 1 FROM campus_purchase_claim x JOIN campus_purchase_claim y
                   ON y.school_id=x.school_id AND y.purchase_id=x.purchase_id AND y.invoice_id<>x.invoice_id
                 JOIN campus_purchase_batch b ON b.school_id=x.school_id AND b.purchase_id=x.purchase_id
                   AND b.receipt_id=u.id AND b.status='accepted'
                 JOIN campus_purchase_allocation a ON a.school_id=x.school_id AND a.invoice_id=x.invoice_id AND a.batch_id=b.id
                 JOIN campus_purchase_allocation z ON z.school_id=y.school_id AND z.invoice_id=y.invoice_id AND z.batch_id=b.id
                 WHERE x.school_id=c.school_id AND x.revision_id=c.id AND y.revision_id=h.id
               ))
             ORDER BY t.id,h.id,o.id
            """,params,rs->{
            var where=rs.getBoolean(2)?"本单其他附件":"同校其他在审或已归档报账";
            String code,type;
            if(rs.getBoolean(3)) { code="duplicate_file"; type="原件内容完全相同"; }
            else if(rs.getBoolean(4)) { code="duplicate_invoice"; type="发票号码重复"; }
            else { code="duplicate_text"; type="识别文本相同"; }
            found.computeIfAbsent(rs.getLong(5),k->new LinkedHashSet<>()).add(
                new Issue(code,"warning","与"+where+"的"+type+"，疑似重复报账，请查验原件。",rs.getLong(1),null));
        });
        return found;
    }

    Map<Long,List<Document>> contracts(Collection<Long> ids) {
        var docs=new HashMap<Long,List<Document>>();
        if(ids.isEmpty()) return docs;
        jdbc.query("""
            SELECT u.id,u.file_name,q.id AS task,q.attempt_count,q.state,r.error_code,r.cached,r.engine,r.pages,r.analysis,
                   d.reviewer_name,d.reviewed_at,d.summary,d.manual,d.decisions,a.revision_id
              FROM campus_attachment a JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key
              LEFT JOIN campus_contract_report r ON r.school_id=a.school_id AND r.attachment_id=a.id
                   AND r.revision_id=a.revision_id AND r.source_sha256=a.content_sha256 AND u.content_sha256=a.content_sha256
              LEFT JOIN campus_risk_task q ON q.id=r.task_id AND q.school_id=r.school_id AND q.kind='contract'
              LEFT JOIN campus_contract_disposition d ON d.school_id=q.school_id AND d.task_id=q.id
              WHERE a.school_id=1 AND a.revision_id IN (:ids) AND a.material_code='contract' ORDER BY a.id
            """,Map.of("ids",ids),rs->{
                String state=switch(Objects.toString(rs.getString("state"),"")) {
                    case "succeeded" -> "ready";
                    case "failed","cancelled" -> "failed";
                    case "queued","running" -> "running";
                    default -> "not_run";
                };
                var reviewed=rs.getTimestamp("reviewed_at");
                var review=reviewed==null?null:new Review(rs.getString("reviewer_name"),reviewed.toInstant().toString(),
                    rs.getString("summary"),rs.getBoolean("manual"),
                    mapper.readValue(rs.getString("decisions"),new TypeReference<List<Decision>>(){}));
                String error=rs.getString("error_code");
                var analysis=state.equals("ready")?analysis(mapper,rs.getString("analysis"),rs.getInt("pages")):null;
                if(state.equals("ready") && analysis==null) { state="failed"; error="invalid_evidence"; }
                docs.computeIfAbsent(rs.getLong("revision_id"),k->new ArrayList<>()).add(
                    new Document(rs.getLong(1),rs.getString(2),rs.getLong("task"),rs.getInt("attempt_count"),state,
                        state.equals("failed")?ContractReview.failure(error):null,
                        rs.getBoolean("cached"),rs.getString("engine"),rs.getInt("pages"),analysis,review));
            });
        return docs;
    }
}
