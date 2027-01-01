package cn.campus.office.platform;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@Profile("local")
@Service
class ClaimAccess {
    private final NamedParameterJdbcTemplate jdbc;
    private final MaterialCatalog catalog;
    ClaimAccess(OfficeStore store,MaterialCatalog catalog) {
        jdbc=new NamedParameterJdbcTemplate(store.db); this.catalog=catalog;
    }

    record Attachment(long id,String name,int size,String code,String label) {}
    record RecordItem(int revision,int stage,String decision,String opinion,String actorName,String decidedAt,String kind) {
        String label() {
            return cn.campus.office.reimbursement.ApprovalRound.steps().get(stage-1)
                +switch(kind) {case "co" -> " · 会签"; case "added" -> " · 加签"; default -> "";};
        }
    }
    record FlowStep(int stage,String name,String kind,String state,String reason) {}
    record Flow(String ruleName,int ruleVersion,int version,List<FlowStep> steps) {}
    record Claim(long id,String claimNo,int revision,long submitterId,String submitterName,String unitName,
        String category,long amountCents,String title,String description,String state,int stage,String createdAt,
        String archivedAt,String archiveNo,boolean canDecide,boolean canResubmit,List<Attachment> attachments,List<RecordItem> records,
        int ruleVersion,String policyName,Budgets.Funding budget,RepairOrders.Source repair,Flow flow) {}

    private static final String SUBMISSION="""
        FROM campus_claim_revision c
        JOIN campus_submission s ON s.school_id=c.school_id AND s.revision_id=c.id
        """;
    private static final String ASSIGNMENT="""
        LEFT JOIN campus_flow_assignment a ON a.school_id=c.school_id AND a.revision_id=c.id AND a.stage=c.current_stage AND a.user_id=:uid
        """;
    private static final String RELATED="""
        LEFT JOIN campus_archive ar ON ar.school_id=c.school_id AND ar.revision_id=c.id
        LEFT JOIN campus_submission newer ON newer.school_id=c.school_id AND newer.previous_id=c.id
        LEFT JOIN campus_purchase_claim pc ON pc.school_id=c.school_id AND pc.revision_id=c.id
        LEFT JOIN campus_travel_claim tc ON tc.school_id=c.school_id AND tc.revision_id=c.id
        """;
    private static final String JOINS=SUBMISSION+ASSIGNMENT+RELATED;
    private static final String BASE=JOINS+" WHERE c.school_id=1 AND ";
    private static final String BASE_WITH_RULES=JOINS+"""
        LEFT JOIN campus_flow_snapshot fs ON fs.school_id=c.school_id AND fs.revision_id=c.id
        JOIN campus_rule_version rv ON rv.school_id=c.school_id AND rv.id=c.rule_version_id
        LEFT JOIN campus_repair wr ON wr.school_id=c.school_id AND wr.claim_no=c.claim_no
        LEFT JOIN campus_budget_entry bh ON bh.school_id=c.school_id AND bh.revision_id=c.id AND bh.phase=1
        LEFT JOIN campus_budget_entry bt ON bt.school_id=c.school_id AND bt.revision_id=c.id AND bt.phase=2
        LEFT JOIN campus_budget_project bp ON bp.school_id=bh.school_id AND bp.budget_year=bh.budget_year
          AND bp.version_no=bh.version_no AND bp.project_code=bh.project_code
        WHERE c.school_id=1 AND
        """;
    private static final String OWN="(c.submitter_id=:uid AND :teacher=1)";
    static final String PENDING="""
        (c.state='in_review' AND a.user_id=:uid AND NOT a.signed AND c.submitter_id<>:uid AND
          ((a.stage=1 AND :head=1 AND c.unit_id=:unit) OR (a.stage=2 AND :finance=1) OR
           (a.stage=3 AND :leader=1) OR (a.stage=4 AND :principal=1)))
        """;
    private static final String MY_DECISION="""
          p.actor_id=:uid AND
          ((p.stage=1 AND :head=1 AND c.unit_id=:unit) OR (p.stage=2 AND :finance=1) OR
           (p.stage=3 AND :leader=1) OR (p.stage=4 AND :principal=1))
        """;
    private static final String DONE="EXISTS (SELECT 1 FROM campus_approval_record p WHERE p.school_id=1 AND p.revision_id=c.id AND "+MY_DECISION+")";

    record ReviewDay(String date,long approved,long rejected,long elapsedSeconds) {}
    static boolean hasReviewOverview(Account actor) {
        return actor.enabled() && !actor.repairWorker() && !actor.has("administrator") && !actor.has("super_admin")
            && OfficeStore.STEPS.stream().anyMatch(actor::has);
    }
    static LocalDate overviewStart(LocalDate today) {
        var monday=today.with(DayOfWeek.MONDAY);
        var first=today.withDayOfMonth(1);
        return monday.isBefore(first)?monday:first;
    }
    List<ReviewDay> reviewDays(Account actor,LocalDate today) {
        if(!hasReviewOverview(actor)) return List.of();
        var filters=args(actor);
        filters.put("start",Timestamp.from(overviewStart(today).atStartOfDay(AnnouncementRules.ZONE).toInstant()));
        filters.put("end",Timestamp.from(today.plusDays(1).atStartOfDay(AnnouncementRules.ZONE).toInstant()));
        return jdbc.query("""
            SELECT DATE(p.decided_at + INTERVAL 8 HOUR),SUM(p.decision='approved'),SUM(p.decision='rejected'),
                SUM(GREATEST(0,TIMESTAMPDIFF(SECOND,c.created_at,p.decided_at)))
            FROM campus_approval_record p
            JOIN campus_claim_revision c ON c.id=p.revision_id AND c.school_id=p.school_id
            WHERE p.school_id=1 AND p.decided_at>=:start AND p.decided_at<:end AND
            """+MY_DECISION+" GROUP BY 1 ORDER BY 1",filters,
            (r,n)->new ReviewDay(r.getString(1),r.getLong(2),r.getLong(3),r.getLong(4)));
    }
    // A handover is scoped to this revision. It never confers approval or correction rights.
    static final String FOLLOWUP="""
        (:finance=1 AND EXISTS (SELECT 1 FROM campus_finance_responsibility w WHERE w.school_id=c.school_id
            AND w.revision_id=c.id AND w.owner_id=:uid AND w.notified_sources IS NOT NULL))
        """;
    private static final String TRANSFER="""
        (:finance=1 AND EXISTS (SELECT 1 FROM campus_finance_responsibility w WHERE w.school_id=c.school_id
            AND w.revision_id=c.id AND w.owner_id=:uid AND w.change_id<>0))
        """;
    static final String ARCHIVE_PARTICIPANT="("+OWN+" OR "+DONE+")";
    static final String PROCESSED="("+DONE+" OR "+TRANSFER+")";
    private static final String VIEW="("+OWN+" OR "+PENDING+" OR "+PROCESSED+" OR (ar.revision_id IS NOT NULL AND :finance=1))";
    // Messages inherit the same visibility as the revision they reference.
    static final String VISIBLE_IDS="SELECT c.id "+BASE+VIEW;
    // Keep the dashboard on the same permission predicates as the claim lists.
    // Do not fetch vouchers, opinions, budgets or rule documents until the user opens a row.
    record DeskClaim(long id,String claimNo,int revision,String submitterName,String unitName,
                     String category,long amountCents,String title,String state,int stage,String createdAt,
                     boolean canDecide,boolean canResubmit) {}
    record ClaimTotals(int pending,int progress,int returns,long amountCents,int units,List<Integer> stages,
                       int missingTodo,int missingProgress) {
        ClaimTotals subtract(List<DeskClaim> sample) {
            int todo=0,active=0;
            for(var c:sample) {
                if(c.canDecide || c.canResubmit) todo++;
                if(!c.canDecide && "in_review".equals(c.state)) active++;
            }
            return new ClaimTotals(pending,progress,returns,amountCents,units,stages,pending+returns-todo,progress-active);
        }
    }
    record DeskPage(List<DeskClaim> rows,ClaimTotals totals) {}
    private static final String DESK_FIELDS="""
        SELECT c.id,c.claim_no,c.revision_no,s.submitter_name,s.unit_name,c.category,c.amount_cents,s.title,
               IF(ar.archive_no IS NULL,c.state,'archived') state,c.current_stage,c.created_at,
               (c.submitter_id=:uid AND c.state='rejected' AND ar.archive_no IS NULL
                 AND pc.purchase_id IS NULL AND tc.travel_id IS NULL AND newer.revision_id IS NULL) resubmit,
        """;
    // Owners are never eligible to sign. Their own history can use the owner index without resolving
    // approvers, delegations, handovers and co-signatures for every archived revision.
    private static final String DESK_OWN=SUBMISSION+RELATED+" WHERE c.school_id=1 AND newer.revision_id IS NULL AND "+OWN;
    private static DeskClaim deskRow(ResultSet r)throws SQLException {
        return new DeskClaim(r.getLong("id"),r.getString("claim_no"),r.getInt("revision_no"),
            r.getString("submitter_name"),r.getString("unit_name"),r.getString("category"),
            r.getLong("amount_cents"),r.getString("title"),r.getString("state"),r.getInt("current_stage"),
            timestamp(r,"created_at"),r.getBoolean("can_decide"),r.getBoolean("resubmit"));
    }
    // Keep owner and assignment predicates on separate index paths. A submitter may never review their own claim.
    private static String deskQuery(Account actor,String where) {
        var branches=new ArrayList<String>();
        if(actor.has("teacher"))
            branches.add(DESK_FIELDS+"0 can_decide "+DESK_OWN+where);
        if(hasReviewOverview(actor))
            branches.add(DESK_FIELDS+"1 can_decide "+BASE+"newer.revision_id IS NULL AND "+PENDING+where);
        return String.join(" UNION ALL ",branches);
    }
    // Only home is bounded. Full queues, search and detail always resolve fresh visibility.
    DeskPage desk(Account actor,boolean home) {
        var query=deskQuery(actor,"");
        if(!AnnouncementRules.eligible(actor) || query.isEmpty()) return new DeskPage(List.of(),null);
        var params=args(actor);
        if(!home) return new DeskPage(jdbc.query(query+" ORDER BY 1 DESC",params,(r,n)->deskRow(r)),null);
        if(!hasReviewOverview(actor)) return teacherHome(params);
        // Include the first four for each role, largest leadership item, newest own applications and returns.
        // Aggregates and rows share one authorized snapshot. Do not infer counts from the truncated payload.
        return jdbc.query("WITH eligible AS ("+query+"""
            ), ranked AS (
              SELECT eligible.*,
                     ROW_NUMBER() OVER(PARTITION BY can_decide,IF(can_decide,current_stage,resubmit)
                        ORDER BY IF(can_decide,created_at,NULL),IF(can_decide,NULL,created_at) DESC,id DESC) AS seq,
                     ROW_NUMBER() OVER(PARTITION BY (can_decide AND current_stage>=3)
                        ORDER BY amount_cents DESC,id DESC) AS by_amount
                FROM eligible
            ), counts AS (
              SELECT SUM(can_decide) pending,SUM(NOT can_decide AND state='in_review') progress,
                     SUM(resubmit) corrections,SUM(IF(can_decide,amount_cents,0)) amount,
                     COUNT(DISTINCT IF(can_decide AND current_stage>=3,unit_name,NULL)) units,
                     SUM(can_decide AND current_stage=1) s1,SUM(can_decide AND current_stage=2) s2,
                     SUM(can_decide AND current_stage=3) s3,SUM(can_decide AND current_stage=4) s4
                FROM eligible
            )
            SELECT ranked.*,counts.* FROM ranked CROSS JOIN counts
             WHERE seq<=4 OR (can_decide AND current_stage>=3 AND by_amount=1) ORDER BY id DESC
            """,params,r->{
                if(!r.next())return new DeskPage(List.of(),null);
                var totals=new ClaimTotals(r.getInt("pending"),r.getInt("progress"),r.getInt("corrections"),
                    r.getLong("amount"),r.getInt("units"),List.of(r.getInt("s1"),r.getInt("s2"),r.getInt("s3"),r.getInt("s4")),0,0);
                var rows=new ArrayList<DeskClaim>();
                do { rows.add(deskRow(r)); } while(r.next());
                return new DeskPage(rows,totals.subtract(rows));
            });
    }
    private DeskPage teacherHome(Map<String,Object> params) {
        // Aggregate only active/rejected owner rows, never previous revisions or archived history.
        var totals=jdbc.queryForObject("""
            SELECT SUM(c.state='in_review' AND ar.archive_no IS NULL),
                   SUM(c.state='rejected' AND ar.archive_no IS NULL AND pc.purchase_id IS NULL AND tc.travel_id IS NULL)
            """+DESK_OWN+" AND c.state IN ('in_review','rejected')",params,(r,n)->
                new ClaimTotals(0,r.getInt(1),r.getInt(2),0,0,List.of(0,0,0,0),0,0));
        String newest=DESK_FIELDS+"0 can_decide "+DESK_OWN;
        String limit=" ORDER BY c.id DESC LIMIT 4";
        String sql=newest+limit;
        if(totals.returns>0)sql="("+sql+") UNION ("+newest+
            " AND c.state='rejected' AND ar.archive_no IS NULL AND pc.purchase_id IS NULL AND tc.travel_id IS NULL"+
            limit+") ORDER BY 1 DESC";
        var rows=jdbc.query(sql,params,(r,n)->deskRow(r));
        return new DeskPage(rows,totals.subtract(rows));
    }
    List<DeskClaim> searchDesk(Account actor,List<String> literals,boolean processed) {
        if(!AnnouncementRules.eligible(actor) || (processed && !hasReviewOverview(actor))) return List.of();
        var params=args(actor);
        var filters=new StringBuilder();
        // Use bound literals, never LIKE syntax. Keep SQL bounded even for 50 one-character terms.
        // The exact per-field matcher runs on the reduced, already authorized set in DeskSearch.
        for(String word:literals.stream().sorted(Comparator.comparingInt(String::length).reversed()).limit(4).toList()) {
            var name="term"+params.size();
            filters.append(" AND LOCATE(:").append(name).append("""
                ,LOWER(CONCAT_WS(' ',CONVERT(c.claim_no USING utf8mb4),s.title,s.submitter_name,s.unit_name)))>0
                """);
            params.put(name,word);
        }
        var sql=processed ? DESK_FIELDS+PENDING+" AS can_decide "+BASE+" ar.revision_id IS NULL AND "+PROCESSED+filters
            : deskQuery(actor,filters.toString());
        return jdbc.query(sql+" ORDER BY 1 DESC",params,(r,n)->deskRow(r));
    }
    static Map<String,Object> args(Account actor) {
        var args=new HashMap<String,Object>();
        args.put("uid",actor.id()); args.put("unit",actor.unitId());
        args.put("teacher",actor.has("teacher")?1:0);
        args.put("head",actor.has("department_head")?1:0);
        args.put("finance",actor.has("finance")?1:0);
        args.put("leader",actor.has("supervising_leader")?1:0);
        args.put("principal",actor.has("school_leader")?1:0);
        return args;
    }
    private static String timestamp(ResultSet r,String column) throws SQLException {
        var value=r.getTimestamp(column);
        return value==null ? null : value.toInstant().toString();
    }
    private static Budgets.Funding funding(ResultSet r) throws SQLException {
        if(r.getObject("budget_year")==null) return null;
        String kind=r.getString("budget_kind");
        return new Budgets.Funding(r.getInt("budget_year"),r.getInt("budget_version"),r.getString("project_code"),
            r.getString("project_name"),kind==null?"held":kind.equals("release")?"released":"spent",
            r.getLong("amount_cents"),r.getLong("budget_after"),r.getBoolean("budget_warning"),
            timestamp(r,"held_at"),timestamp(r,"settled_at"));
    }
    Claim get(Account actor,long id) {
        return list(actor,"detail",id).stream().findFirst().orElseThrow(OfficeError::forbidden);
    }

    // Reprint must not decode a historical policy or reconstruct a route using a later engine.
    record ArchiveKey(long id,String claimNo,int revision,long amountCents,String archiveNo,String archivedAt) {}
    ArchiveKey archive(Account actor,long id,boolean financeOnly) {
        if(financeOnly) requireFinance(actor);
        var params=args(actor);
        params.put("id",id);
        var key=jdbc.query("""
            SELECT c.id,c.claim_no,c.revision_no,c.amount_cents,ar.archive_no,ar.archived_at
            """+BASE+"c.id=:id AND "+VIEW,params,(r,n)->new ArchiveKey(r.getLong(1),r.getString(2),r.getInt(3),
                r.getLong(4),r.getString(5),timestamp(r,"archived_at"))).stream().findFirst().orElseThrow(OfficeError::forbidden);
        if(key.archiveNo()==null || key.archivedAt()==null) throw OfficeError.conflict("仅已归档的报账单可查阅电子档案");
        return key;
    }

    List<Resubmissions.Comparison> resubmissions(Account actor,Claim claim) {
        if(claim.revision()<=1) return List.of();
        var params=args(actor);
        params.put("number",claim.claimNo());
        params.put("owner",claim.submitterId());
        params.put("last",claim.revision());
        var versions=new TreeMap<Integer,Resubmissions.Version>();
        var rules=new HashMap<Integer,MaterialRules>();
        // Apply the same permissions to BOTH sides of each comparison, including reassigned tasks.
        jdbc.query("""
            SELECT c.revision_no,s.title,s.description,c.category,c.amount_cents,rv.version_no,rv.policy_json,
                   COALESCE(note.note,'') AS response,t.object_key,t.material_code,f.file_name
            FROM campus_claim_revision c
            JOIN campus_submission s ON s.school_id=c.school_id AND s.revision_id=c.id
            JOIN campus_rule_version rv ON rv.school_id=c.school_id AND rv.id=c.rule_version_id
            LEFT JOIN campus_resubmission_note note ON note.school_id=c.school_id AND note.revision_id=c.id
            JOIN campus_attachment t ON t.school_id=c.school_id AND t.revision_id=c.id
            JOIN campus_upload f ON f.school_id=t.school_id AND f.object_key=t.object_key
            WHERE c.school_id=1 AND c.claim_no=:number AND c.submitter_id=:owner AND c.revision_no<=:last
              AND c.id IN (
            """+VISIBLE_IDS+" AND c.claim_no=:number) ORDER BY c.revision_no,t.id",params,r->{
                int number=r.getInt("revision_no"), version=r.getInt("version_no");
                if(!rules.containsKey(version)) rules.put(version,catalog.decode(version,r.getString("policy_json")));
                if(!versions.containsKey(number)) {
                    var summary=new Resubmissions.Summary(r.getString("title"),r.getString("description"),
                        r.getString("category"),r.getLong("amount_cents"),version);
                    versions.put(number,new Resubmissions.Version(number,summary,r.getString("response"),new ArrayList<>()));
                }
                String code=r.getString("material_code");
                versions.get(number).proofs().add(new Resubmissions.Proof(r.getString("object_key"),code,
                    rules.get(version).label(code)+" · "+r.getString("file_name")));
            });
        var reasons=new HashMap<Integer,String>();
        for(var item:claim.records()) if(item.decision().equals("rejected")) reasons.put(item.revision(),item.opinion());
        return versions.descendingMap().values().stream().filter(v->v.number()>1)
            .map(v->Resubmissions.compare(versions.get(v.number()-1),v,reasons.getOrDefault(v.number()-1,""))).toList();
    }
    // Resolve the role actually assigned to this revision, including dual-role users.
    // Additional roles do not turn a personal or departmental preview into a finance assignment.
    private static void requireFinance(Account actor) {
        if(!actor.has("finance") || actor.has("super_admin") || actor.has("administrator")) throw forbidden();
    }
    Claim finance(Account actor,long id) {
        requireFinance(actor);
        return get(new Account(actor.id(),actor.username(),actor.name(),actor.unitId(),actor.unitName(),
            List.of("finance"),actor.enabled()),id);
    }

    String contractScope(Account actor,Claim claim) {
        if(actor.has("finance") && claim.archiveNo()!=null) return "full";
        if(actor.has("teacher") && claim.submitterId()==actor.id()) return "preview";
        var args=args(actor); args.put("revision",claim.id());
        if(actor.has("finance") && !jdbc.queryForList("SELECT c.id "+BASE+"c.id=:revision AND "+TRANSFER,args,Long.class).isEmpty())
            return "full";
        var stages=jdbc.queryForList("""
            SELECT stage FROM campus_flow_assignment WHERE school_id=1 AND revision_id=:revision AND user_id=:uid
            """,args,Integer.class);
        if(stages.isEmpty()) throw forbidden();
        return switch(stages.getFirst()) {
            case 1 -> "preview";
            case 2,4 -> "full";
            default -> "summary";
        };
    }
    boolean mayDownload(Account actor,String key) {
        var params=args(actor); params.put("file",key);
        if(!jdbc.queryForList("SELECT c.id "+BASE+VIEW+"""
            AND EXISTS (SELECT 1 FROM campus_attachment t WHERE t.school_id=c.school_id
             AND t.revision_id=c.id AND t.object_key=:file
             AND (t.material_code<>'contract' OR (ar.revision_id IS NOT NULL AND :finance=1)
            """+" OR "+TRANSFER+"""
                 OR EXISTS (SELECT 1 FROM campus_flow_assignment viewable WHERE viewable.school_id=1
                    AND viewable.revision_id=c.id AND viewable.user_id=:uid AND viewable.stage IN (1,2,4)))) LIMIT 1
            """,params,Long.class).isEmpty()) return true;
        return !jdbc.queryForList("SELECT c.id "+BASE+VIEW+"""
            AND EXISTS (SELECT 1 FROM campus_repair wr
              JOIN campus_repair_file f ON f.school_id=wr.school_id AND f.repair_id=wr.id AND f.is_source
              JOIN campus_upload u ON u.school_id=f.school_id AND u.id=f.upload_id
              WHERE wr.school_id=c.school_id AND wr.claim_no=c.claim_no AND u.object_key=:file) LIMIT 1
            """,params,Long.class).isEmpty();
    }

    // The workbook needs only these fields. Never hydrate policies, files or flow steps for export.
    record LedgerRow(long id,String claimNo,int revision,String submitterName,String unitName,String category,
        long amountCents,String title,String description,String state,String createdAt,String archivedAt,String archiveNo,
        int attachmentCount,List<RecordItem> records,Budgets.Funding budget) {}
    List<LedgerRow> archivedSelection(Account actor,Set<Long> selection) {
        if(!actor.has("finance") || actor.has("administrator") || actor.has("super_admin") || actor.repairWorker())
            throw forbidden();
        var params=args(actor);
        params.put("ids",selection);
        var rows=jdbc.query("""
            SELECT c.id,c.claim_no,c.revision_no,s.submitter_name,s.unit_name,c.category,c.amount_cents,s.title,s.description,
                   c.created_at,ar.archived_at,ar.archive_no,
                   (SELECT COUNT(*) FROM campus_attachment t WHERE t.school_id=c.school_id AND t.revision_id=c.id) AS files,
                   bh.budget_year,bh.version_no AS budget_version,bh.project_code,bp.name AS project_name,bh.warning AS budget_warning,
                   COALESCE(bt.available_after_cents,bh.available_after_cents) AS budget_after,
                   bh.created_at AS held_at,bt.created_at AS settled_at,bt.kind AS budget_kind
            FROM campus_archive ar
            JOIN campus_claim_revision c ON c.school_id=ar.school_id AND c.id=ar.revision_id
            JOIN campus_submission s ON s.school_id=c.school_id AND s.revision_id=c.id
            LEFT JOIN campus_budget_entry bh ON bh.school_id=c.school_id AND bh.revision_id=c.id AND bh.phase=1
            LEFT JOIN campus_budget_entry bt ON bt.school_id=c.school_id AND bt.revision_id=c.id AND bt.phase=2
            LEFT JOIN campus_budget_project bp ON bp.school_id=bh.school_id AND bp.budget_year=bh.budget_year
                AND bp.version_no=bh.version_no AND bp.project_code=bh.project_code
            WHERE ar.school_id=1 AND ar.revision_id IN (:ids)
            ORDER BY ar.archived_at DESC,ar.revision_id DESC
            """,params,(r,n)->new LedgerRow(r.getLong("id"),r.getString("claim_no"),r.getInt("revision_no"),
                r.getString("submitter_name"),r.getString("unit_name"),r.getString("category"),r.getLong("amount_cents"),
                r.getString("title"),r.getString("description"),"archived",timestamp(r,"created_at"),timestamp(r,"archived_at"),
                r.getString("archive_no"),r.getInt("files"),new ArrayList<>(),funding(r)));
        if(rows.size()!=selection.size())throw forbidden();
        var history=new HashMap<Long,List<RecordItem>>();
        rows.forEach(row->history.put(row.id,row.records));
        loadHistory(params,history::get);
        return rows;
    }

    List<Claim> list(Account actor,String scope,Long id) {
        return list(actor,scope,id,null);
    }
    List<Claim> pendingPage(Account actor,List<Long> ids) {
        if(ids.isEmpty()) return List.of();
        return list(actor,"pending",null,ids);
    }
    private List<Claim> list(Account actor,String scope,Long id,List<Long> page) {
        var params=args(actor); params.put("id",id);
        String filter=switch(scope) {
            case "mine" -> OWN+" AND newer.revision_id IS NULL";
            case "pending" -> PENDING;
            case "processed" -> PROCESSED;
            case "processedOpen" -> "ar.revision_id IS NULL AND "+PROCESSED;
            case "archive" -> "ar.revision_id IS NOT NULL AND "+VIEW;
            case "detail" -> "c.id=:id AND "+VIEW;
            default -> throw invalid("请选择有效的单据范围");
        };
        if(page!=null) {
            filter+=" AND c.id IN (:page)";
            params.put("page",page);
        }
        var byId=new LinkedHashMap<Long,Claim>();
        var versions=new HashMap<Integer,MaterialRules>();
        var claims=jdbc.query("SELECT c.*,s.title,s.description,s.submitter_name,s.unit_name,ar.archive_no,ar.archived_at,pc.purchase_id,tc.travel_id,"
            +"wr.id AS repair_id,wr.repair_no,wr.place AS repair_place,wr.quote_version,wr.source_description,"
            +"bh.budget_year,bh.version_no AS budget_version,bh.project_code,bp.name AS project_name,bh.warning AS budget_warning,"
            +"COALESCE(bt.available_after_cents,bh.available_after_cents) AS budget_after,"
            +"bh.created_at AS held_at,bt.created_at AS settled_at,bt.kind AS budget_kind,"
            +"rv.version_no,rv.policy_json,newer.revision_id AS newer_id,fs.rule_name,fs.version_no AS flow_version,"+PENDING+" AS allowed "+BASE_WITH_RULES+filter
            +("archive".equals(scope) ? " ORDER BY ar.archived_at DESC,c.id DESC" : " ORDER BY c.id DESC"),params,(r,n)->{
            boolean archived=r.getString("archive_no")!=null;
            String state=archived?"archived":r.getString("state");
            int version=r.getInt("version_no");
            if(!versions.containsKey(version)) versions.put(version,catalog.decode(version,r.getString("policy_json")));
            return new Claim(r.getLong("id"),r.getString("claim_no"),r.getInt("revision_no"),r.getLong("submitter_id"),
                r.getString("submitter_name"),r.getString("unit_name"),r.getString("category"),r.getLong("amount_cents"),
                r.getString("title"),page==null?r.getString("description"):"",state,r.getInt("current_stage"),timestamp(r,"created_at"),
                timestamp(r,"archived_at"),r.getString("archive_no"),r.getBoolean("allowed"),
                actor.has("teacher") && actor.id()==r.getLong("submitter_id") && state.equals("rejected") && r.getObject("newer_id")==null
                    && r.getObject("purchase_id")==null && r.getObject("travel_id")==null,
                new ArrayList<>(),new ArrayList<>(),version,versions.get(version).name(),funding(r),
                page!=null || r.getObject("repair_id")==null?null:new RepairOrders.Source(r.getLong("repair_id"),r.getString("repair_no"),
                    r.getString("repair_place"),r.getLong("amount_cents"),r.getInt("quote_version"),
                    r.getString("source_description"),new ArrayList<>()),
                new Flow(Objects.requireNonNullElse(r.getString("rule_name"),"默认四级审批"),
                    r.getInt("flow_version"),r.getInt("lock_version"),new ArrayList<>()));
        });
        if(claims.isEmpty()) return claims;
        for(Claim claim:claims) byId.put(claim.id,claim);
        params.put("ids",byId.keySet());
        jdbc.query("""
            SELECT a.revision_id,a.stage,IF(a.delegate_id IS NULL,a.actor_name,u.display_name) AS signer,a.kind,a.reason,p.decision
            FROM campus_flow_assignment a
            JOIN campus_user u ON u.school_id=a.school_id AND u.id=a.user_id
            LEFT JOIN campus_approval_record p ON p.school_id=a.school_id AND p.revision_id=a.revision_id
                AND p.stage=a.stage AND p.slot=a.slot
            WHERE a.school_id=1 AND a.revision_id IN (:ids) ORDER BY a.revision_id,a.stage,a.slot
            """,params,r->{
                var claim=byId.get(r.getLong(1));
                int stage=r.getInt(2);
                String state=r.getString(6);
                if(state==null) state=!"in_review".equals(claim.state)?"closed":stage==claim.stage?"pending":"waiting";
                claim.flow.steps.add(new FlowStep(stage,r.getString(3),r.getString(4),state,r.getString(5)));
            });
        // The pending table needs routing for batch eligibility, never attachments or comments.
        if(page!=null) return claims;
        if(claims.stream().anyMatch(c->c.repair!=null)) jdbc.query("""
            SELECT c.id,u.id,u.file_name,u.file_size FROM campus_claim_revision c
            JOIN campus_repair wr ON wr.school_id=c.school_id AND wr.claim_no=c.claim_no
            JOIN campus_repair_file f ON f.school_id=wr.school_id AND f.repair_id=wr.id AND f.is_source
            JOIN campus_upload u ON u.school_id=f.school_id AND u.id=f.upload_id
            WHERE c.school_id=1 AND c.id IN (:ids) ORDER BY c.id,f.version_no,u.id
            """,params,r->{
                byId.get(r.getLong(1)).repair.files().add(new RepairOrders.Proof(r.getLong(2),r.getString(3),r.getInt(4)));
            });
        jdbc.query("""
            SELECT t.revision_id,f.id,f.file_name,f.file_size,t.material_code FROM campus_attachment t
            JOIN campus_upload f ON f.school_id=t.school_id AND f.object_key=t.object_key
            WHERE t.school_id=1 AND t.revision_id IN (:ids) ORDER BY t.id
            """,params,rs->{
            var claim=byId.get(rs.getLong(1));
            String code=rs.getString(5);
            claim.attachments.add(new Attachment(rs.getLong(2),rs.getString(3),rs.getInt(4),code,versions.get(claim.ruleVersion).label(code)));
        });
        loadHistory(params,key->byId.get(key).records);
        return claims;
    }
    private void loadHistory(Map<String,Object> params,java.util.function.LongFunction<List<RecordItem>> records) {
        jdbc.query("""
            SELECT current_rev.id,h.revision_no,p.stage,p.decision,p.opinion,a.actor_name,p.decided_at,a.kind
            FROM campus_claim_revision current_rev
            JOIN campus_claim_revision h ON h.school_id=current_rev.school_id AND h.claim_no=current_rev.claim_no
                AND h.revision_no<=current_rev.revision_no
            JOIN campus_approval_record p ON p.school_id=h.school_id AND p.revision_id=h.id
            JOIN campus_assignment a ON a.school_id=p.school_id AND a.revision_id=p.revision_id AND a.stage=p.stage AND a.slot=p.slot AND a.user_id=p.actor_id
            WHERE current_rev.school_id=1 AND current_rev.id IN (:ids)
            ORDER BY current_rev.id,h.revision_no,p.stage,p.decided_at,p.slot
            """,params,rs->{
            records.apply(rs.getLong(1)).add(new RecordItem(rs.getInt(2),rs.getInt(3),rs.getString(4),
                rs.getString(5),rs.getString(6),timestamp(rs,"decided_at"),rs.getString(8)));
        });
    }
}
