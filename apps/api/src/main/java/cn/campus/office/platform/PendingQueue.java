package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.ApprovalSummary.Brief;
import static cn.campus.office.platform.OfficeError.*;

/** Permission-bound queue. Count and filter the compact projection, hydrate only this page. */
@RestController @Profile("local")
@RequestMapping("/api/v1/claims")
class PendingQueue {
    private final NamedParameterJdbcTemplate jdbc;
    private final ClaimAccess access;
    private final PendingBriefs briefs;
    private final DashboardReads reads;

    PendingQueue(OfficeStore store,ClaimAccess access,PendingBriefs briefs,DashboardReads reads) {
        this.reads=reads;
        jdbc=new NamedParameterJdbcTemplate(store.db);
        this.access=access; this.briefs=briefs;
    }

    static final Set<String> TAGS=Set.of("all","risk","review","contract","receipt","budget","final","joint","wait","unknown");
    record Row(long id,int revision,String title,String unit,long created,boolean joint,boolean budget,boolean terminal,
               RiskCenterReports.Input input,boolean formal,int risk,long edit,long check,String checked) {}
    record Unit(String name,int count,String cents) {}
    record Focus(long id,int revision,String claimNo,String title,List<String> tags,Brief brief) {}
    record Board(List<Unit> units,Map<String,Integer> counts,Focus focus) {}
    record Selection(int page,List<Long> ids,int total,String totalCents,Board board) {}
    record Page(int page,List<ClaimAccess.Claim> items,int total,String totalCents,Board board,Map<Long,Brief> briefs) {}

    @GetMapping(params="page")
    public Page list(@AuthenticationPrincipal Ticket ticket,@RequestParam String scope,
                     @RequestParam int page,@RequestParam(defaultValue="12") int size,
                     @RequestParam(defaultValue="all") String tag,@RequestParam(defaultValue="") String department,
                     @RequestParam Map<String,String> params) {
        var actor=ticket.user();
        if(!ClaimAccess.hasReviewOverview(actor)) throw forbidden();
        if(!"pending".equals(scope) || page<1 || size<1 || size>50 || !TAGS.contains(tag)
            || department.length()>200) throw invalid("请核对待审筛选条件和页码");
        var fields=new Fields(new HashMap<>(params)).only("scope","page","size","keyword","category","start","end","tag","department");
        fields.data().remove("scope");
        var filter=ArchiveQuery.Filter.parse(fields,0);
        return reads.queue(ticket,params,()->load(actor,filter,department,tag,page,size));
    }

    private Page load(OfficeStore.Account actor,ArchiveQuery.Filter filter,String department,String tag,int page,int size) {
        var rows=authorized(actor,filter);
        var available=briefs.read(rows);
        var selection=select(rows,available,department,tag,page,size);
        var items=access.pendingPage(actor,selection.ids);
        // A timed delegation may end between reads, even in the same database snapshot.
        if(items.size()!=selection.ids.size() || items.stream().anyMatch(c->!c.canDecide()))
            throw conflict("待审岗位已变化，请刷新列表");
        available.keySet().retainAll(new HashSet<>(selection.ids));
        return new Page(selection.page,items,selection.total,selection.totalCents,selection.board,available);
    }

    private List<Row> authorized(OfficeStore.Account actor,ArchiveQuery.Filter f) {
        var args=ClaimAccess.args(actor);
        var filter=new StringBuilder(ClaimAccess.PENDING);
        if(!f.category().isEmpty()) { filter.append(" AND c.category=:category"); args.put("category",f.category()); }
        if(f.start()!=null) { filter.append(" AND c.created_at>=:start"); args.put("start",f.start()); }
        if(f.until()!=null) { filter.append(" AND c.created_at<:until"); args.put("until",f.until()); }
        if(!f.keyword().isEmpty()) {
            filter.append(' ').append("""
                AND (LOCATE(:kw,LOWER(CONVERT(c.claim_no USING utf8mb4)))>0 OR LOCATE(:kw,LOWER(s.title))>0 OR
                     LOCATE(:kw,LOWER(s.submitter_name))>0 OR LOCATE(:kw,LOWER(s.unit_name))>0)
                """);
            args.put("kw",f.keyword().toLowerCase(Locale.ROOT));
        }
        return jdbc.query("""
            SELECT c.id,c.revision_no,s.title,s.unit_name,c.created_at,
                EXISTS (SELECT 1 FROM campus_assignment x WHERE x.school_id=c.school_id AND x.revision_id=c.id
                    AND x.stage=c.current_stage AND x.kind<>'primary'), bh.warning,
                NOT EXISTS (SELECT 1 FROM campus_assignment x
                    LEFT JOIN campus_approval_record p ON p.school_id=x.school_id AND p.revision_id=x.revision_id
                        AND p.stage=x.stage AND p.slot=x.slot
                    WHERE x.school_id=c.school_id AND x.revision_id=c.id AND
                        (x.stage>c.current_stage OR (x.stage=c.current_stage AND x.slot<>a.slot AND p.actor_id IS NULL))),
                c.claim_no,c.amount_cents,COALESCE(rp.threshold_cents,rv.receipt_limit_cents),
                COALESCE(rb.threshold_basis,'unit_price'),mr.rule_version_id IS NOT NULL,COALESCE(cp.version_no,1),
                (SELECT MAX(e.version_no) FROM campus_voucher_edit e WHERE e.school_id=c.school_id AND e.revision_id=c.id),
                (SELECT MAX(ch.id) FROM campus_finance_check ch WHERE ch.school_id=c.school_id AND ch.revision_id=c.id),
                w.checked_sources
            FROM campus_claim_revision c JOIN campus_submission s ON s.school_id=c.school_id AND s.revision_id=c.id
            JOIN campus_flow_assignment a ON a.school_id=c.school_id AND a.revision_id=c.id AND a.stage=c.current_stage AND a.user_id=:uid
            JOIN campus_rule_version rv ON rv.school_id=c.school_id AND rv.id=c.rule_version_id
            LEFT JOIN campus_material_release mr ON mr.school_id=c.school_id AND mr.rule_version_id=c.rule_version_id
            LEFT JOIN campus_claim_risk_policy cp ON cp.school_id=c.school_id AND cp.revision_id=c.id
            LEFT JOIN campus_risk_policy rp ON rp.school_id=c.school_id AND rp.version_no=cp.version_no
            LEFT JOIN campus_risk_basis rb ON rb.school_id=cp.school_id AND rb.version_no=cp.version_no
            LEFT JOIN campus_finance_watch w ON w.school_id=c.school_id AND w.revision_id=c.id
            LEFT JOIN campus_budget_entry bh ON bh.school_id=c.school_id AND bh.revision_id=c.id AND bh.phase=1
            WHERE c.school_id=1 AND
            """+filter+" ORDER BY c.id DESC",args,(r,n)->new Row(r.getLong(1),r.getInt(2),r.getString(3),
                r.getString(4),r.getTimestamp(5).getTime(),r.getBoolean(6),r.getBoolean(7),r.getBoolean(8),
                new RiskCenterReports.Input(r.getLong(1),r.getString(9),r.getLong(10),r.getLong(11),RiskPolicies.Basis.valueOf(r.getString(12))),
                r.getBoolean(13),r.getInt(14),r.getLong(15),r.getLong(16),r.getString(17)));
    }

    // Mirrors signals() and boardRows(). Unknown evidence can be reviewed manually, never auto-cleared.
    static List<String> tags(Row row,Brief b) {
        var tags=new ArrayList<String>();
        if(row.joint) tags.add("joint");
        if(row.budget) tags.add("budget");
        if(row.terminal) tags.add("final");
        if(b==null || b.id()!=row.id || b.revision()!=row.revision) tags.add("unknown");
        else {
            if(b.late() || b.materialGaps()>0 || b.discrepancies()>0 || b.high()>0 || b.overLimit()>0) tags.add("risk");
            if(b.contractsPending()>0) tags.add("contract");
            if(b.pendingReceipts()>0 || b.incompleteReceipts()>0) tags.add("receipt");
            if(b.late() || b.pendingChecks()>0 || b.needsVerification() || b.contractsPending()>0 ||
                b.pendingReceipts()>0 || b.incompleteReceipts()>0 || b.materialGaps()>0 || b.discrepancies()>0) tags.add("review");
            if(b.waiting()) tags.add("wait");
        }
        return tags;
    }

    static int rank(List<String> tags,Brief b) {
        if(tags.contains("risk")) return b.late()?0:1;
        if(tags.contains("review")) return 2;
        if(tags.contains("budget")) return 3;
        if(tags.contains("unknown")) return 4;
        if(tags.contains("wait")) return 5;
        return b.medium()>0 || b.manual()>0?6:7;
    }

    static Selection select(List<Row> rows,Map<Long,Brief> briefs,String department,String tag,int page,int size) {
        var counts=new HashMap<String,Integer>();
        var groups=new HashMap<String,Unit>();
        var matches=new ArrayList<Long>();
        var seen=new HashSet<Long>();
        long amount=0,created=0;
        Focus focus=null;
        int best=Integer.MAX_VALUE;
        for(var row:rows) {
            if(!seen.add(row.id)) continue;
            long cents=row.input.amount();
            var prior=groups.getOrDefault(row.unit,new Unit(row.unit,0,"0"));
            groups.put(row.unit,new Unit(row.unit,prior.count+1,Long.toString(Math.addExact(Long.parseLong(prior.cents),cents))));
            if(!department.isEmpty() && !department.equals(row.unit)) continue;
            var b=briefs.get(row.id);
            var tags=tags(row,b);
            counts.merge("all",1,Integer::sum);
            tags.forEach(key->counts.merge(key,1,Integer::sum));
            if(!"all".equals(tag) && !tags.contains(tag)) continue;
            matches.add(row.id);
            amount=Math.addExact(amount,cents);
            int rank=rank(tags,b);
            if(rank<best || (rank==best && row.created<created)) {
                best=rank;
                created=row.created;
                focus=new Focus(row.id,row.revision,row.input.claimNo(),row.title,tags,tags.contains("unknown")?null:b);
            }
        }
        var units=groups.values().stream().sorted(Comparator.comparingLong((Unit u)->Long.parseLong(u.cents))
            .reversed().thenComparing(Unit::name)).toList();
        int current=Math.min(page,Math.max(1,Math.ceilDiv(matches.size(),size)));
        int offset=(current-1)*size;
        var ids=List.copyOf(matches.subList(offset,Math.min(matches.size(),offset+size)));
        return new Selection(current,ids,matches.size(),Long.toString(amount),new Board(units,counts,focus));
    }
}
