package cn.campus.office.platform;

import java.sql.Timestamp;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.MultiValueMap;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.platform.RiskCenter.*;

@RestController
@Profile("local")
@RequestMapping("/api/v1/risk")
class RiskCenterApi {
    private final OfficeStore store;
    private final NamedParameterJdbcTemplate jdbc;
    private final RiskCenterReports reports;
    private final ObjectMapper mapper;
    private static final int BATCH=64;
    private final JointReports jointReports;
    private final QualitySamples samples;
    RiskCenterApi(OfficeStore store,RiskCenterReports reports,ObjectMapper mapper,JointReports jointReports,QualitySamples samples) {
        this.samples=samples;
        this.jointReports=jointReports;
        this.store=store;
        jdbc=new NamedParameterJdbcTemplate(store.db);
        this.reports=reports;
        this.mapper=mapper;
    }

    private static void finance(Account actor) {
        if(!actor.has("finance") || actor.has("administrator") || actor.has("super_admin")) throw forbidden();
    }

    @GetMapping("/center") @Transactional(readOnly=true)
    public Center center(@AuthenticationPrincipal Ticket ticket,@RequestParam MultiValueMap<String,String> params) {
        var actor=ticket.user();
        boolean anonymous=actor.has("super_admin");
        if(anonymous) {
            if(!params.isEmpty()) throw forbidden();
        } else finance(actor);
        var query=Query.parse(params);
        var tally=new Tally(query,anonymous);
        long before=Long.MAX_VALUE;
        while(true) {
            var revisions=select(actor,query,null,before);
            if(revisions.isEmpty()) break;
            boolean financeOnly="finance".equals(query.kind()),contractOnly="contract".equals(query.kind());
            var indexed=load(revisions,!contractOnly,!financeOnly);
            for(var revision:revisions) {
                var record=indexed.get(revision.id());
                record.entries.forEach((key,value)->tally.accept(row(revision,key,value,record.actions.get(key))));
            }
            if(revisions.size()<BATCH) break;
            before=revisions.getLast().id();
        }
        return tally.finish();
    }

    @GetMapping("/records/{key}") @Transactional(readOnly=true)
    public Detail detail(@AuthenticationPrincipal Ticket ticket,@PathVariable String key) {
        finance(ticket.user());
        return find(ticket.user(),key,null).detail;
    }

    @PostMapping("/records/{key}/feedback") @Transactional(isolation=Isolation.READ_COMMITTED)
    public Detail feedback(@AuthenticationPrincipal Ticket ticket,@PathVariable String key,
                           @RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),false);
        finance(actor);
        var change=Change.parse(body);
        var current=find(actor,key,change);
        var row=current.detail.record();
        var history=current.detail.history();
        change.check(history.isEmpty()?null:history.getFirst(),row.historical());
        store.db.update("""
            INSERT INTO campus_risk_feedback(school_id,revision_id,record_key,base_id,action,note,actor_id,actor_name,original_signal)
            VALUES(1,?,?,?,?,?,?,?,?)
            """,row.revisionId(),key,change.baseId(),change.action(),change.note(),actor.id(),actor.name(),
            mapper.writeValueAsString(current.original));
        store.audit(actor.id(),"risk_feedback_"+change.action(),store.insertedId());
        if(Set.of("correct","dismiss").contains(change.action()))
            samples.collect(actor.id(),()->List.of(QualitySamples.risk(row.kind(),row.code(),row.level())));
        return find(actor,key,null).detail;
    }

    private record Current(Detail detail,Signal original) {}
    private Current find(Account actor,String key,Change writing) {
        long id=revision(key);
        var revisions=select(actor,null,id,Long.MAX_VALUE);
        if(revisions.size()!=1) throw forbidden();
        if(writing!=null) {
            // All updates for this revision serialize; the unique successor index is a second guard.
            store.db.queryForObject("""
                SELECT id FROM campus_claim_revision WHERE school_id=1 AND id=? FOR UPDATE
                """,Long.class,id);
        }
        var indexed=load(revisions,true,true).get(id);
        var entry=indexed.entries.get(key);
        if(entry==null) throw missing();
        var record=row(revisions.getFirst(),key,entry,indexed.actions.get(key));
        var history=store.db.query("""
            SELECT id,action,note,actor_name,created_at FROM campus_risk_feedback
            WHERE school_id=1 AND revision_id=? AND record_key=? ORDER BY id DESC
            """,(rs,n)->new Feedback(rs.getLong(1),rs.getString(2),rs.getString(3),rs.getString(4),
                rs.getTimestamp(5).toInstant().toString()),id,key);
        return new Current(new Detail(record,history,entry.reviewNote()),entry.signal());
    }

    /** Reduce multi-role users to finance scope: personal or departmental previews are not review assignments. */
    private List<Revision> select(Account actor,Query query,Long selected,long before) {
        var args=ClaimAccess.args(actor);
        args.put("before",before);
        String filter=" WHERE c.school_id=1 AND c.id<:before";
        if(!actor.has("super_admin")) {
            for(String role:List.of("teacher","head","leader","principal")) args.put(role,0);
            filter+=" AND c.id IN ("+ClaimAccess.VISIBLE_IDS+")";
        } else if(selected!=null || query==null) throw forbidden();
        if(selected!=null) {
            args.put("chosen",selected);
            filter+=" AND c.id=:chosen";
        }
        if(query!=null) {
            if(!query.q().isBlank()) {
                filter+=" AND (LOCATE(:search,LOWER(CONVERT(c.claim_no USING utf8mb4)))"
                    +" OR LOCATE(:search,LOWER(s.unit_name)) OR LOCATE(:search,LOWER(s.title)))";
                args.put("search",query.q().toLowerCase(Locale.ROOT));
            }
            if(query.start()!=null) {
                args.put("start",Timestamp.from(query.start()));
                filter+=" AND c.created_at>=:start";
            }
            if(query.end()!=null) {
                args.put("end",Timestamp.from(query.end()));
                filter+=" AND c.created_at<:end";
            }
        }
        return jdbc.query("""
            SELECT c.id,c.claim_no,c.revision_no,s.title,s.unit_name,c.created_at,COALESCE(cp.version_no,1),c.amount_cents,
                   COALESCE(rp.threshold_cents,rv.receipt_limit_cents),COALESCE(rb.threshold_basis,'unit_price')
              FROM campus_claim_revision c
              JOIN campus_submission s ON s.school_id=c.school_id AND s.revision_id=c.id
              JOIN campus_rule_version rv ON rv.school_id=c.school_id AND rv.id=c.rule_version_id
              LEFT JOIN campus_claim_risk_policy cp ON cp.school_id=c.school_id AND cp.revision_id=c.id
              LEFT JOIN campus_risk_policy rp ON rp.school_id=cp.school_id AND rp.version_no=cp.version_no
              LEFT JOIN campus_risk_basis rb ON rb.school_id=cp.school_id AND rb.version_no=cp.version_no
            """+filter+" ORDER BY c.id DESC LIMIT "+BATCH,args,(rs,n)->new Revision(
                rs.getLong(1),rs.getString(2),rs.getInt(3),rs.getString(4),rs.getString(5),
                rs.getTimestamp(6).toInstant().toString(),rs.getInt(7),rs.getLong(8),rs.getLong(9),
                RiskPolicies.Basis.valueOf(rs.getString(10))));
    }

    private record Indexed(Map<String,Entry> entries,Map<String,String> actions) {}
    private Map<Long,Indexed> load(List<Revision> revisions,boolean finance,boolean contract) {
        var ids=revisions.stream().map(Revision::id).toList();
        var documents=reports.contracts(ids);
        var results=reports.finance(finance?revisions.stream().map(Revision::finance).toList():List.of());
        var joint=finance?jointReports.load(ids,results,documents,false):Map.<Long,JointReview.Result>of();
        var indexed=new HashMap<Long,Indexed>();
        for(var rev:revisions) {
            var entries=entries(rev,results.get(rev.id()),contract?documents.getOrDefault(rev.id(),List.of()):List.of());
            RiskCenter.joint(entries,rev,joint.get(rev.id()));
            indexed.put(rev.id(),new Indexed(entries,new HashMap<>()));
        }
        jdbc.query("""
            SELECT f.revision_id,f.record_key,f.action,f.original_signal
              FROM campus_risk_feedback f JOIN (
                SELECT MAX(id) AS last_id FROM campus_risk_feedback
                WHERE school_id=1 AND revision_id IN (:ids) GROUP BY revision_id,record_key
              ) latest ON latest.last_id=f.id WHERE f.school_id=1 ORDER BY f.id DESC
            """,Map.of("ids",ids),rs->{
                var record=indexed.get(rs.getLong(1));
                String key=rs.getString(2);
                record.actions.put(key,rs.getString(3));
                if(!record.entries.containsKey(key)) {
                    var old=mapper.readValue(rs.getString(4),Signal.class);
                    if(old.kind().equals("finance")?finance:contract) record.entries.put(key,new Entry(old,null,true));
                }
            });
        return indexed;
    }
}
