package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.ClaimAccess.Claim;
import static cn.campus.office.platform.FinanceReview.*;
import static cn.campus.office.platform.OfficeError.*;

@Service
@Profile("local")
class VoucherStore {
    private final OfficeStore store;
    private final ObjectMapper mapper;
    private final RiskCenterReports reports;
    private final QualitySamples samples;
    VoucherStore(OfficeStore store,ObjectMapper mapper,RiskCenterReports reports,QualitySamples samples) {
        this.samples=samples;
        this.store=store; this.mapper=mapper; this.reports=reports;
    }

    void lock(long id) {
        if(store.db.queryForList("SELECT id FROM campus_claim_revision WHERE school_id=1 AND id=? FOR UPDATE",
            Long.class,id).isEmpty()) throw forbidden();
    }

    Map<Long,List<Edit>> history(Collection<Long> ids) {
        var records=new HashMap<Long,List<Edit>>();
        new NamedParameterJdbcTemplate(store.db).query("""
            SELECT e.version_no,f.id,e.actor_name,e.created_at,e.reason,e.changes_json,e.revision_id
              FROM campus_voucher_edit e JOIN campus_attachment t
                ON t.school_id=e.school_id AND t.id=e.attachment_id AND t.revision_id=e.revision_id
              JOIN campus_upload f ON f.school_id=t.school_id AND f.object_key=t.object_key
              WHERE e.school_id=1 AND e.revision_id IN (:ids) ORDER BY e.version_no DESC
            """,Map.of("ids",ids),r->{
                records.computeIfAbsent(r.getLong(7),ignored->new ArrayList<>()).add(
                    new Edit(r.getLong(1),r.getLong(2),r.getString(3),r.getTimestamp(4).toInstant().toString(),
                    r.getString(5),mapper.readValue(r.getString(6),new TypeReference<List<Delta>>(){})));
            });
        return records;
    }
    private String token(long id,boolean lock) {
        var states=store.db.query("""
            SELECT t.id,HEX(t.content_sha256),q.engine_version,q.attempt,q.state
            FROM campus_attachment t LEFT JOIN campus_finance_review q
              ON q.school_id=t.school_id AND q.attachment_id=t.id
            WHERE t.school_id=1 AND t.revision_id=? ORDER BY t.id
            """+(lock?" FOR UPDATE":""),(r,n)->r.getLong(1)+"/"+r.getString(2)+"/"+r.getString(3)+"/"
                +r.getInt(4)+"/"+r.getString(5),id);
        return HexFormat.of().formatHex(OfficeStore.digest(String.join("|",states).getBytes(StandardCharsets.UTF_8)));
    }
    Result view(Claim claim,RiskCenterReports.Trial trial) {
        var input=store.db.queryForObject("""
            SELECT COALESCE(rp.threshold_cents,rv.receipt_limit_cents),COALESCE(rb.threshold_basis,'unit_price')
              FROM campus_claim_revision c
              JOIN campus_rule_version rv ON rv.school_id=c.school_id AND rv.id=c.rule_version_id
              LEFT JOIN campus_claim_risk_policy cp ON cp.school_id=c.school_id AND cp.revision_id=c.id
              LEFT JOIN campus_risk_policy rp ON rp.school_id=cp.school_id AND rp.version_no=cp.version_no
              LEFT JOIN campus_risk_basis rb ON rb.school_id=cp.school_id AND rb.version_no=cp.version_no
             WHERE c.school_id=1 AND c.id=?
            """,(rs,n)->new RiskCenterReports.Input(claim.id(),claim.claimNo(),claim.amountCents(),
                rs.getLong(1),RiskPolicies.Basis.valueOf(rs.getString(2))),claim.id());
        var result=reports.finance(List.of(input),trial).get(claim.id());
        if(result.documents().size()!=claim.attachments().size()) throw conflict("原件清单发生变化，请重新打开报账详情");
        var history=history(List.of(claim.id())).getOrDefault(claim.id(),List.of());
        return new Result(result.status(),true,result.thresholdCents(),result.updatedAt(),result.claimAmountCents(),result.invoiceTotalCents(),
            result.receiptTotalCents(),result.documents(),result.issues(),history.isEmpty()?0:history.getFirst().version(),
            token(claim.id(),false),claim.canDecide() && claim.stage()==2 && !result.status().equals("running")
                && claim.records().stream().noneMatch(p->p.revision()==claim.revision() && p.stage()==2),history,result.thresholdBasis());
    }

    record Original(long attachment,byte[] digest,String name,byte[] bytes,String engine,Facts facts) {}
    Original original(long id,long upload) {
        var source=store.db.query("""
            SELECT t.id,t.content_sha256,f.file_name,f.payload,q.engine_version,COALESCE(e.effective_json,q.result_json),e.version_no
              FROM campus_attachment t
              JOIN campus_upload f ON f.school_id=t.school_id AND f.object_key=t.object_key AND f.content_sha256=t.content_sha256
              JOIN campus_finance_review q ON q.school_id=t.school_id AND q.attachment_id=t.id AND q.revision_id=t.revision_id
                AND q.material_code=t.material_code AND q.content_sha256=t.content_sha256 AND q.state='ready'
              LEFT JOIN campus_voucher_edit e ON e.school_id=t.school_id AND e.attachment_id=t.id
                AND e.revision_id=t.revision_id AND e.engine_version=q.engine_version AND e.content_sha256=t.content_sha256
              WHERE t.school_id=1 AND t.revision_id=? AND f.id=? AND t.material_code<>'contract'
                AND (q.engine_version=? OR e.version_no IS NOT NULL)
              ORDER BY e.version_no DESC LIMIT 1
            """,(r,n)->{
                Facts facts=mapper.readValue(r.getString(6),Facts.class);
                if(facts==null || !(r.getObject(7)==null?facts.valid():facts.validEdited()))
                    throw conflict("票据原件或原文位置校验失败");
                return new Original(r.getLong(1),r.getBytes(2),r.getString(3),r.getBytes(4),r.getString(5),facts);
            },id,upload,FinanceWorker.VERSION)
            .stream().findFirst().orElseThrow(OfficeError::forbidden);
        if(!Arrays.equals(OfficeStore.digest(source.bytes),source.digest))
            throw conflict("票据原件或原文位置校验失败");
        AttachmentsApi.mediaType(source.name,source.bytes);
        return source;
    }

    // The caller holds the same revision lock as the approval path. Previews perform no writes.
    Result correct(Claim claim,Account actor,VoucherChanges.Input edit,boolean save) {
        if(!claim.canDecide() || claim.stage()!=2) throw forbidden();
        long id=claim.id();
        if(save && store.count("SELECT COUNT(*) FROM campus_approval_record WHERE school_id=1 AND revision_id=? AND stage=2",id)>0)
            throw conflict("已有财务签名，请退回补正后再修改票据字段");
        String current=token(id,save);
        if(!current.equals(edit.token()) ||
            store.count("SELECT COALESCE(MAX(version_no),0) FROM campus_voucher_edit WHERE school_id=1 AND revision_id=?",id)!=edit.version())
            throw conflict("识别结果或人工修正已更新，请重新打开单据核对");
        if(store.count("""
            SELECT COUNT(*) FROM campus_finance_review
            WHERE school_id=1 AND revision_id=? AND state IN ('queued','running')
            """,id)>0) throw conflict("票据仍在识别，请稍后核对");
        var source=original(id,edit.attachmentId());
        var updated=VoucherChanges.apply(source.facts,edit.changes());
        var facts=updated.facts();
        if(!save) return view(claim,new RiskCenterReports.Trial(source.attachment,edit.attachmentId(),facts));
        store.db.update("""
            INSERT INTO campus_voucher_edit(school_id,revision_id,version_no,attachment_id,actor_id,actor_name,
                reason,changes_json,effective_json,engine_version,content_sha256,invoice_number,invoice_code)
                VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?)
            """,id,edit.version()+1,source.attachment,actor.id(),actor.name(),edit.reason(),
            mapper.writeValueAsString(updated.changes()),mapper.writeValueAsString(facts),source.engine,source.digest,
            facts.invoiceNumber(),facts.invoiceCode());
        store.audit(actor.id(),"voucher_edit",id);
        samples.collect(actor.id(),()->QualitySamples.voucher(facts.kind(),updated.changes()));
        return view(claim,null);
    }
}
