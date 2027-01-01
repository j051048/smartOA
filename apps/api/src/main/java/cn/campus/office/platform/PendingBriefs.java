package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.ApprovalSummary.Brief;
import cn.campus.office.platform.FinanceReview.Issue;

/**
 * Only compact, actor-independent counts are reusable. No originals, OCR text, grants,
 * assignment information or clearance tokens are kept. Decisions always recompute live.
 * Read the inputs in the SAME repeatable-read transaction as PendingQueue.
 */
@Service @Profile("local")
class PendingBriefs {
    private final NamedParameterJdbcTemplate jdbc;
    private final RiskCenterReports reports;
    private final JointReports joint;
    private final VoucherStore vouchers;
    private final FinanceClearance clearance;

    PendingBriefs(OfficeStore store,RiskCenterReports reports,JointReports joint,VoucherStore vouchers,FinanceClearance clearance) {
        this.jdbc=new NamedParameterJdbcTemplate(store.db);
        this.reports=reports; this.joint=joint; this.vouchers=vouchers; this.clearance=clearance;
    }

    // The revision and its material/risk bindings are immutable. Task processing, edits,
    // dispositions and cross-claim duplicate flags can still change after submission.
    record Stamp(String sources,long edit,long check,String reviewedSources,List<Issue> comparisons) {}
    record Cached(Stamp stamp,Brief brief) {}
    private final Map<Long,Cached> cache=Collections.synchronizedMap(new LinkedHashMap<>(128,.75f,true) {
        @Override protected boolean removeEldestEntry(Map.Entry<Long,Cached> e) { return size()>4096; }
    });
    private static class Sources {
        final List<String> tasks=new ArrayList<>(), vouchers=new ArrayList<>(), versions=new ArrayList<>();
        int contracts;
        void read(java.sql.ResultSet r) throws java.sql.SQLException {
            tasks.add(FinanceFollowups.source(r));
            vouchers.add(r.getLong(1)+"/"+r.getString(8)+"/"+r.getString(9)+"/"+r.getInt(3)+"/"+r.getString(2));
            versions.add(r.getString(10)+"/"+r.getString(11)+"/"+r.getLong(12)+"/"+r.getLong(13)+"/"+r.getString(14));
            if("contract".equals(r.getString(15))) contracts++;
        }
        String fingerprint() {
            return digest(String.join("|",tasks)+"#"+String.join("|",vouchers)+"#"+String.join("|",versions));
        }
        String digest(String s) { return HexFormat.of().formatHex(OfficeStore.digest(s.getBytes(StandardCharsets.UTF_8))); }
    }
    Map<Long,Brief> read(List<PendingQueue.Row> authorized) {
        var results=new HashMap<Long,Brief>();
        // Bound IN parameters on large queues. Recheck duplicate matches on every read, even
        // if another person's invoice was corrected, withdrawn or newly submitted.
        for(int start=0;start<authorized.size();start+=512) {
            var rows=authorized.subList(start,Math.min(start+512,authorized.size()));
            var ids=rows.stream().map(PendingQueue.Row::id).toList();
            var contexts=reports.contexts(rows.stream().map(PendingQueue.Row::input).toList(),null);
            var sources=new HashMap<Long,Sources>();
            jdbc.query("""
                SELECT a.id,f.state,f.attempt,j.state,j.attempt,t.state,t.attempt_count,
                       HEX(a.content_sha256),f.engine_version,f.updated_at,j.updated_at,t.id,d.task_id,
                       j.engine_version,a.material_code,a.revision_id
                FROM campus_attachment a
                LEFT JOIN campus_finance_review f ON f.school_id=a.school_id AND f.attachment_id=a.id
                LEFT JOIN campus_joint_source j ON j.school_id=a.school_id AND j.attachment_id=a.id
                LEFT JOIN campus_contract_report c ON c.school_id=a.school_id AND c.attachment_id=a.id
                LEFT JOIN campus_risk_task t ON t.school_id=c.school_id AND t.id=c.task_id
                LEFT JOIN campus_contract_disposition d ON d.school_id=c.school_id AND d.task_id=c.task_id
                WHERE a.school_id=1 AND a.revision_id IN (:ids) ORDER BY a.id
                """,Map.of("ids",ids),r->{
                    sources.computeIfAbsent(r.getLong(16),k->new Sources()).read(r);
                });
            var missing=new ArrayList<PendingQueue.Row>();
            var stamps=new HashMap<Long,Stamp>();
            for(var row:rows) {
                long id=row.id();
                var data=sources.get(id);
                if(data==null) continue; // A broken evidence set cannot qualify for batch agreement.
                var stamp=new Stamp(data.fingerprint(),row.edit(),row.check(),row.checked(),contexts.get(id));
                var hit=cache.get(id);
                if(hit!=null && hit.stamp.equals(stamp)) results.put(id,hit.brief);
                else {
                    stamps.put(id,stamp);
                    missing.add(row);
                }
            }
            for(int i=0;i<missing.size();i+=64)
                assemble(missing.subList(i,Math.min(i+64,missing.size())),sources,contexts,results);
            stamps.forEach((id,stamp)->{
                var brief=results.get(id);
                if(brief!=null) cache.put(id,new Cached(stamp,brief));
            });
        }
        return results;
    }

    private void assemble(List<PendingQueue.Row> rows,Map<Long,Sources> sources,Map<Long,List<Issue>> contexts,
                          Map<Long,Brief> output) {
        var ids=rows.stream().map(PendingQueue.Row::id).toList();
        try {
            var contracts=reports.contracts(ids);
            var bills=reports.finance(rows.stream().map(PendingQueue.Row::input).toList(),null,contexts);
            var edits=vouchers.history(ids);
            var checks=clearance.history(ids);
            // The assigned flag affects editing only. A compact summary never grants editing.
            var combos=joint.load(ids,bills,contracts,false);
            for(var row:rows) {
                long id=row.id();
                var data=sources.get(id);
                var raw=bills.get(id);
                var combo=combos.get(id);
                if(combo==null || raw==null || combo.documents().size()!=data.tasks.size()
                        || raw.documents().size()!=data.tasks.size()) continue;
                var history=edits.getOrDefault(id,List.of());
                var bill=new FinanceReview.Result(raw.status(),true,raw.thresholdCents(),raw.updatedAt(),raw.claimAmountCents(),
                    raw.invoiceTotalCents(),raw.receiptTotalCents(),raw.documents(),raw.issues(),row.edit(),
                    data.digest(String.join("|",data.vouchers)),false,history,raw.thresholdBasis());
                var status=FinanceFollowups.status(data.tasks);
                var names=new HashMap<Long,String>();
                bill.documents().forEach(doc->names.put(doc.id(),doc.name()));
                var docs=contracts.getOrDefault(id,List.of());
                if(docs.size()!=data.contracts) continue;
                var report=clearance.assemble(id,status,bill,combo,row.formal(),
                    row.checked()!=null && !row.checked().equals(status.token()),false,row.risk(),names,
                    docs,checks.getOrDefault(id,List.of()));
                output.put(id,ApprovalSummary.project(id,row.revision(),data.contracts,bill,combo,report,docs,false));
            }
        } catch(OfficeError | tools.jackson.core.JacksonException malformed) {
            // Isolate one invalid revision without marking it green or hiding its neighbours.
            // Database/transport errors fail the whole request and are never cached.
            if(rows.size()>1) {
                int half=rows.size()/2;
                assemble(rows.subList(0,half),sources,contexts,output);
                assemble(rows.subList(half,rows.size()),sources,contexts,output);
            }
        }
    }
}
