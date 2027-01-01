package cn.campus.office.platform;

import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.reimbursement.MaterialPolicy.CATEGORIES;

/** Bounded archive projection. Neither the count nor the page reads uploads, rule JSON or workflow views. */
final class ArchiveQuery {
    static final int BATCH=2000;
    private static final ZoneId ZONE=ZoneId.of("Asia/Shanghai");
    private static final String REVISION=" JOIN campus_claim_revision c ON c.school_id=ar.school_id AND c.id=ar.revision_id ";
    private static final String SUBMISSION=" JOIN campus_submission s ON s.school_id=ar.school_id AND s.revision_id=ar.revision_id ";
    private static final String SUBMISSION_BY_REVISION=" JOIN campus_submission s ON s.school_id=c.school_id AND s.revision_id=c.id ";
    private static final String ARCHIVE=" LEFT JOIN campus_archive ar ON ar.school_id=c.school_id AND ar.revision_id=c.id ";
    private static final String SIGNED="""
         FROM campus_approval_record p
         JOIN campus_claim_revision c ON c.school_id=p.school_id AND c.id=p.revision_id
        """;
    private static final String SORT=" ORDER BY ar.archived_at DESC,ar.revision_id DESC LIMIT :limit OFFSET :offset";
    private final NamedParameterJdbcTemplate jdbc;
    private final Map<String,Object> params;
    private final String from,where;
    private final boolean needRevision,processed;
    private final long snapshot;
    private String seek="";
    // Production document numbers have a 12-character suffix. Older partial terms
    // and literal punctuation continue to use substring matching.
    static String exactNumber(String text) {
        String normalized=text.toUpperCase(Locale.ROOT);
        return normalized.matches("(BX|DA)-(?:[0-9A-F]{12}|[SL][0-9]{11})")?normalized:"";
    }

    record Row(long id,String claimNo,int revision,long submitterId,String submitterName,String unitName,
        String category,long amountCents,String title,String state,int stage,String createdAt,String archivedAt,String archiveNo) {}
    record Page(List<Row> items,int page,int size,long total,String totalCents,long snapshot) {}
    record Totals(long count,String cents,long latest) {}
    record Filter(String keyword,String terms,String category,Timestamp start,Timestamp until,long snapshot,
                  boolean processed,String state) {
        static Filter parse(Fields f,long snapshot) {
            String category=f.text("category",32,false);
            if(!category.isEmpty() && !CATEGORIES.contains(category))throw invalid("请核对归档类别");
            var start=day(f.text("start",10,false),0);
            var until=day(f.text("end",10,false),1);
            if(start!=null && until!=null && !start.before(until))throw invalid("结束日期不能早于起始日期");
            if(snapshot<0 || snapshot>253402271999999L)throw invalid("请刷新归档列表");
            String keyword=f.text("keyword",120,false),terms=f.text("terms",120,false);
            if(!keyword.isEmpty() && !terms.isEmpty())throw invalid("请选择一种归档搜索方式");
            String scope=f.text("scope",16,false),state=f.text("state",16,false);
            if(!Set.of("","archive","processed").contains(scope))throw invalid("请选择有效的单据范围");
            boolean processed="processed".equals(scope);
            if(processed) {
                if(!terms.isEmpty() || !Set.of("","in_review","rejected","archived").contains(state))
                    throw invalid("请核对已办记录筛选条件");
            } else if(!state.isEmpty())throw invalid("归档台账不能指定审批状态");
            return new Filter(keyword,terms,category,start,until,snapshot,processed,state);
        }
        private static Timestamp day(String text,int adjust) {
            if(text.isEmpty())return null;
            try {
                var value=LocalDate.parse(text);
                if(value.getYear()<1001 || value.getYear()>9998)throw invalid("请核对归档日期");
                return Timestamp.from(value.plusDays(adjust).atStartOfDay(ZONE).toInstant());
            } catch(DateTimeException e) { throw invalid("请核对归档日期"); }
        }
    }

    ArchiveQuery(NamedParameterJdbcTemplate jdbc,Account actor,Filter f) {
        this.jdbc=jdbc;
        if(!actor.enabled() || actor.repairWorker() || actor.has("administrator") || actor.has("super_admin"))throw forbidden();
        params=ClaimAccess.args(actor);
        boolean finance=actor.has("finance");
        String exact=exactNumber(f.keyword);
        boolean search=!f.keyword.isEmpty() && exact.isEmpty();
        boolean combined=!f.terms.isEmpty();
        processed=f.processed;
        needRevision=!processed && (!finance || !f.category.isEmpty() || combined);
        var sql=new StringBuilder();
        if(processed) {
            // Finance's school-wide archive grant must not expand their own processed history.
            if(Collections.disjoint(actor.roles(),OfficeStore.STEPS))throw forbidden();
            // Within LedgerApi's repeatable-read snapshot, an account with no incoming
            // handover can use the actor index directly. uq_flow_signature guarantees
            // one row per actor and revision even with co-signatures and delegates.
            // A historical handover only selects the general plan. The responsibility
            // view in PROCESSED still checks the *current* owner of every revision.
            boolean transfers=finance && Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS (SELECT 1 FROM campus_finance_handover WHERE school_id=1 AND to_id=:uid)
                """,params,Boolean.class));
            boolean archive=search || exact.startsWith("DA-") || !f.state.isEmpty();
            from=(transfers?" FROM campus_claim_revision c ":SIGNED)
                +(archive?ARCHIVE:"")+(search?SUBMISSION_BY_REVISION:"");
            sql.append(" WHERE c.school_id=1 AND ").append(transfers?ClaimAccess.PROCESSED:ClaimAccess.MY_DECISION);
            if(f.state.equals("archived"))sql.append(" AND ar.revision_id IS NOT NULL");
            else if(!f.state.isEmpty()){
                sql.append(" AND ar.revision_id IS NULL AND c.state=:state");
                params.put("state",f.state);
            }
        } else {
            from=" FROM campus_archive ar "+(search||combined?SUBMISSION:"");
            sql.append(" WHERE ar.school_id=1");
            // On a closed revision PENDING cannot apply. Transfers require finance, already covered by that role.
            if(!finance)sql.append(" AND ").append(ClaimAccess.ARCHIVE_PARTICIPANT);
        }
        if(!exact.isEmpty()) {
            sql.append(" AND ").append(exact.startsWith("DA-")?"ar.archive_no":processed?"c.claim_no":"ar.claim_no").append("=:document");
            params.put("document",exact);
        }
        if(search) {
            // LOCATE treats %, _ and backslash literally. Codes use a binary collation in the legacy schema.
            sql.append(" AND (LOCATE(:kw,LOWER(CONVERT(").append(processed?"c.claim_no":"ar.claim_no").append("""
                 USING utf8mb4)))>0 OR LOCATE(:kw,LOWER(CONVERT(ar.archive_no USING utf8mb4)))>0
                   OR LOCATE(:kw,LOWER(s.title))>0 OR LOCATE(:kw,LOWER(s.submitter_name))>0
                   OR LOCATE(:kw,LOWER(s.unit_name))>0)
                """);
            params.put("kw",f.keyword.toLowerCase(Locale.ROOT));
        }
        if(combined) {
            // Both workbenches match each word separately. Include all searchable summary fields
            // before applying LIMIT so users can find older records by archive number + person.
            int i=0;
            for(String term:new LinkedHashSet<>(Arrays.asList(f.terms.toLowerCase(Locale.ROOT).split("(?U)\\s+")))) {
                if("报账 报销 已归档 ¥ ·".contains(term))continue;
                String key="term"+i++;
                String document=exactNumber(term);
                if(!document.isEmpty()) {
                    sql.append(document.startsWith("DA-")?" AND ar.archive_no=:":" AND ar.claim_no=:").append(key);
                    params.put(key,document);
                    continue;
                }
                sql.append(" AND (LOCATE(:").append(key).append(",LOWER(CONCAT_WS(' ',")
                    .append("CONVERT(ar.claim_no USING utf8mb4),CONVERT(ar.archive_no USING utf8mb4),")
                    .append("s.title,s.submitter_name,s.unit_name,")
                    .append("CASE c.category WHEN 'procurement' THEN '采购报账' WHEN 'repair' THEN '维修报账' ")
                    .append("WHEN 'rental' THEN '设备租赁报账' WHEN 'service' THEN '服务报账' WHEN 'travel' THEN '差旅报账' END");
                if(term.matches("[0-9.,]+"))sql.append(",FORMAT(c.amount_cents/100,2)");
                sql.append(")))>0)");
                params.put(key,term);
            }
        }
        if(!f.category.isEmpty()) {sql.append(" AND c.category=:category");params.put("category",f.category);}
        String date=processed?"c.created_at":"ar.archived_at";
        if(f.start!=null) {sql.append(" AND ").append(date).append(">=:start");params.put("start",f.start);}
        if(f.until!=null) {sql.append(" AND ").append(date).append("<:until");params.put("until",f.until);}
        snapshot=f.snapshot;
        if(snapshot>0) {
            sql.append(processed?" AND c.id<=:cutoff":" AND ar.archived_at<=:cutoff");
            params.put("cutoff",processed?snapshot:new Timestamp(snapshot));
        }
        where=sql.toString();
    }
    static long number(Map<String,String> args,String key,long fallback,long max) {
        String text=args.get(key);
        if(text==null)return fallback;
        if(!text.matches("[0-9]{1,15}"))throw invalid("请核对归档分页参数");
        long value=Long.parseLong(text);
        if(value<1 || value>max)throw invalid("请核对归档分页参数");
        return value;
    }
    static Page read(NamedParameterJdbcTemplate jdbc,Account actor,Map<String,String> args) {
        var fields=new Fields(new HashMap<>(args)).only("scope","state","page","size","keyword","terms","category","start","end","snapshot","afterId","afterTime");
        var filter=Filter.parse(fields,number(args,"snapshot",0,253402271999999L));
        int page=(int)number(args,"page",1,Integer.MAX_VALUE);
        int size=(int)number(args,"size",20,100);
        long id=0,time=0;
        if(args.containsKey("afterId") || args.containsKey("afterTime")) {
            id=number(args,"afterId",0,999999999999999L);
            time=number(args,"afterTime",0,253402271999999L);
            if(page<=1 || id==0 || filter.snapshot==0 ||
                    (filter.processed ? time!=0 || id>filter.snapshot : time==0 || time>filter.snapshot))
                throw invalid("翻页位置已失效，请刷新后重试");
        }
        var query=new ArchiveQuery(jdbc,actor,filter);
        if(id!=0) {
            query.params.put("lastId",id);
            if(query.processed) query.seek=" AND c.id<:lastId";
            else {
                query.params.put("lastTime",new Timestamp(time));
                query.seek=" AND (ar.archived_at<:lastTime OR (ar.archived_at=:lastTime AND ar.revision_id<:lastId))";
            }
        }
        return query.page(page,size);
    }
    private Totals totals() {
        String latest=processed?"MAX(c.id)":"MAX(ar.archived_at)";
        return jdbc.queryForObject("SELECT COUNT(*),COALESCE(SUM(c.amount_cents),0),"+latest
            +from+(processed?"":REVISION)+where,params,(r,n)->new Totals(r.getLong(1),r.getBigDecimal(2).toPlainString(),
                processed?r.getLong(3):r.getTimestamp(3)==null?0:r.getTimestamp(3).getTime()));
    }
    // A deep random jump can start from the older end of the same authorized
    // snapshot. Only the inner scan reverses. The outer page always sorts DESC.
    record Window(long offset,int limit,boolean oldestFirst) {
        static Window nearest(long offset,int size,long count) {
            int length=(int)Math.min(size,Math.max(0,count-offset));
            long reverse=count-offset-length;
            return length>0 && reverse<offset ? new Window(reverse,length,true) : new Window(offset,length,false);
        }
    }
    private String selection(Window window) {
        params.put("offset",window.offset); params.put("limit",window.limit);
        if(processed)return "SELECT c.id AS revision_id"+from+where+seek+
            (window.oldestFirst?" ORDER BY c.id ASC":" ORDER BY c.id DESC")+" LIMIT :limit OFFSET :offset";
        return "SELECT ar.revision_id,ar.archived_at"+from+(needRevision?REVISION:"")+where+seek+SORT;
    }
    private Page page(int page,int size) {
        Totals totals=totals();
        long offset=(long)(page-1)*size;
        var window=processed && seek.isEmpty()?Window.nearest(offset,size,totals.count):
            new Window(seek.isEmpty()?offset:0,size,false);
        List<Row> rows=offset>=totals.count?List.of():jdbc.query("""
            SELECT c.id,c.claim_no,c.revision_no,c.submitter_id,s.submitter_name,s.unit_name,c.category,c.amount_cents,
                   s.title,c.current_stage,c.created_at,ar.archived_at,ar.archive_no,c.state
            FROM (
            """+selection(window)+"""
            ) pick JOIN campus_claim_revision c ON c.school_id=1 AND c.id=pick.revision_id
            """+ARCHIVE+SUBMISSION_BY_REVISION+(processed?" ORDER BY pick.revision_id DESC":
                " ORDER BY pick.archived_at DESC,pick.revision_id DESC"),params,(r,n)->
                new Row(r.getLong(1),r.getString(2),r.getInt(3),r.getLong(4),r.getString(5),r.getString(6),
                    r.getString(7),r.getLong(8),r.getString(9),r.getString(13)==null?r.getString(14):"archived",
                    r.getInt(10),r.getTimestamp(11).toInstant().toString(),
                    r.getTimestamp(12)==null?null:r.getTimestamp(12).toInstant().toString(),r.getString(13)));
        return new Page(rows,page,size,totals.count,totals.cents,snapshot==0?totals.latest:snapshot);
    }
    static Set<Long> exportIds(NamedParameterJdbcTemplate jdbc,Account actor,Object filter) {
        if(!(filter instanceof Map<?,?> raw))throw invalid("请提供归档筛选条件");
        var data=new HashMap<String,Object>();
        raw.forEach((k,v)->data.put(String.valueOf(k),v));
        var f=new Fields(data).only("keyword","category","start","end","snapshot","batch","total");
        long batch=f.id("batch");
        if(batch>Integer.MAX_VALUE)throw invalid("请核对导出分卷");
        var query=new ArchiveQuery(jdbc,actor,Filter.parse(f,f.id("snapshot")));
        if(f.data().containsKey("total") && query.totals().count!=f.id("total"))
            throw conflict("归档记录已变化，请刷新后重新导出");
        var ids=jdbc.query(query.selection(new Window((batch-1)*BATCH,BATCH,false)),query.params,(r,n)->r.getLong(1));
        if(ids.isEmpty())throw conflict("该卷没有可导出的归档单，请刷新后重试");
        return new LinkedHashSet<>(ids);
    }
}
