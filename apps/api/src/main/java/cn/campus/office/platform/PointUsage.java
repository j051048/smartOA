package cn.campus.office.platform;

import java.math.BigDecimal;
import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import static cn.campus.office.platform.OfficeError.*;

/** One immutable snapshot per distinct service. Derive its current state from the business outcome
 * instead of maintaining another worker, balance or copy of the source data. All amounts in SQL are
 * integer millionths of a point. A per-million integer price multiplied by token count is already exact. */
final class PointUsage {
    private PointUsage() {}
    private static final int SIZE=20;
    record Totals(long calls,long success,long running,long released,long inputTokens,long outputTokens,
                  String settled,String reserved,String available,String overage,String agentPoints,String modelPoints) {}
    record Group(long id,String label,long calls,long success,long running,long released,long inputTokens,long outputTokens,
                 String settled,String reserved) {}
    record Event(String source,long id,String service,String model,long userId,String person,long unitId,String unit,
                 String state,long version,String createdAt,long inputTokens,long outputTokens,String settled,String reserved) {}
    record Report(String month,String group,int page,int size,long total,List<Group> groups,List<Event> events) {}

    // The gateway can return an incomplete map which AdvicePlan.resolved rejects. Require all expected
    // fields, trusted positive counts from the final attempt, and a saved ready result for settlement.
    private static final String MEASURED="""
        measured AS (
          SELECT e.*,m.id AS final_call_id,p.input_price,p.output_price,
            CASE
              WHEN r.state='running' OR a.state IN ('queued','running') THEN 'running'
              WHEN r.state='success' THEN 'success'
              WHEN a.state='ready' AND m.status_code='OK' AND a.input_tokens BETWEEN 1 AND 16384
                AND a.output_tokens BETWEEN 1 AND 512 AND m.input_tokens=a.input_tokens AND m.output_tokens=a.output_tokens
                AND e.expected_fields>0 AND JSON_LENGTH(a.actions_json)=e.expected_fields THEN 'success'
              ELSE 'released'
            END outcome,
            a.input_tokens,a.output_tokens,
            CASE WHEN e.source_type='model' THEN p.input_price*16384+p.output_price*512 ELSE
              1000000*CASE e.service_code WHEN 'guide' THEN p.guide_price WHEN 'invoice' THEN p.invoice_price
                           WHEN 'receipt' THEN p.receipt_price WHEN 'contract' THEN p.contract_price ELSE 0 END
            END hold_units,
            p.input_price*a.input_tokens+p.output_price*a.output_tokens AS actual_units
          FROM campus_point_event e
          JOIN campus_point_plan p ON p.school_id=e.school_id AND p.month_start=e.month_start AND p.version_no=e.version_no
          LEFT JOIN campus_agent_run r ON e.source_type='agent' AND r.school_id=e.school_id AND r.id=e.source_id AND r.user_id=e.user_id
          LEFT JOIN campus_ai_advice a ON e.source_type='model' AND a.school_id=e.school_id AND a.id=e.source_id AND a.actor_id=e.user_id
          LEFT JOIN campus_model_call m ON m.school_id=e.school_id AND m.advice_id=a.id AND m.attempt=a.attempt
          WHERE e.school_id=1
        """;
    static final String EVENTS="WITH "+MEASURED+" AND e.month_start=? ";
    static final String VALUED="""
        ), valued AS (
          SELECT measured.*,
            IF(outcome='running',hold_units,0) AS reserved,
            IF(outcome='success',IF(source_type='agent',hold_units,actual_units),0) AS settled,
            IF(outcome='success',COALESCE(input_tokens,0),0) AS inputs,
            IF(outcome='success',COALESCE(output_tokens,0),0) AS outputs
          FROM measured
        )
        """;
    // A call page covers attempts, a point event covers one advisory task. Join the final attempt
    // only, using the admission's signed plan (which can be in an earlier month than a retry).
    static final String CALL_POINTS=MEASURED+"""
          AND e.source_type='model' AND e.service_code=a.scene AND a.scene=m.scene AND m.actor_id=e.user_id
          AND m.id IN (SELECT id FROM log_page)
          AND EXISTS (SELECT 1 FROM campus_license_grant g WHERE g.school_id=e.school_id
                      AND g.month_start=e.month_start AND g.version_no=e.version_no)
        """+VALUED;
    static final String SUMS="""
        COUNT(*) calls,SUM(outcome='success') successes,SUM(outcome='running') running,SUM(outcome='released') released,
        SUM(inputs) inputs,SUM(outputs) outputs,COALESCE(SUM(settled),0) settled,COALESCE(SUM(reserved),0) reserved
        """;

    static String points(BigDecimal units) {
        return units.movePointLeft(6).stripTrailingZeros().toPlainString();
    }
    static Totals summarize(long quota,long calls,long success,long running,long released,long input,long output,
                            BigDecimal spent,BigDecimal held,BigDecimal agents) {
        BigDecimal left=BigDecimal.valueOf(quota).movePointRight(6).subtract(spent).subtract(held);
        return new Totals(calls,success,running,released,input,output,points(spent),points(held),
            points(left.max(BigDecimal.ZERO)),points(left.negate().max(BigDecimal.ZERO)),points(agents),points(spent.subtract(agents)));
    }
    static Totals totals(JdbcTemplate db,LocalDate month,long quota) {
        return db.queryForObject(EVENTS+VALUED+"SELECT "+SUMS+"""
            ,COALESCE(SUM(IF(source_type='agent',settled,0)),0) agents FROM valued
            """,(r,n)->summarize(quota,r.getLong("calls"),r.getLong("successes"),r.getLong("running"),
                r.getLong("released"),r.getLong("inputs"),r.getLong("outputs"),r.getBigDecimal("settled"),
                r.getBigDecimal("reserved"),r.getBigDecimal("agents")),month);
    }

    record Query(YearMonth month,String group,int page,Long user,Long unit,String keyword) {
        private static Long id(Fields f,String key) {
            String value=f.text(key,18,false);
            if(value.isEmpty()) return null;
            if(!value.matches("[1-9][0-9]{0,17}")) throw invalid("请核对筛选编号");
            return Long.valueOf(value);
        }
        static Query parse(Map<String,String> args,YearMonth now) {
            var f=new Fields(new HashMap<>(args)).only("month","group","page","userId","unitId","keyword");
            var month=SchoolPoints.month(args.get("month"),now);
            String group=args.getOrDefault("group","user");
            if(!Set.of("user","unit","event").contains(group)) throw invalid("请选择账号、部门或明细");
            long page=ArchiveQuery.number(args,"page",1,1_000_000);
            return new Query(month,group,(int)page,id(f,"userId"),id(f,"unitId"),f.text("keyword",64,false));
        }
    }

    static Report report(JdbcTemplate db,Query q) {
        var params=new ArrayList<Object>();
        params.add(q.month.atDay(1));
        var where=new StringBuilder();
        if(q.user!=null) { where.append(" AND e.user_id=?");params.add(q.user); }
        if(q.unit!=null) { where.append(" AND e.unit_id=?");params.add(q.unit); }
        if(!q.keyword.isEmpty()) {
            where.append(" AND (LOCATE(?,e.person)>0 OR LOCATE(?,e.unit_name)>0)");
            params.add(q.keyword);params.add(q.keyword);
        }
        boolean events=q.group.equals("event");
        String column=q.group.equals("unit")?"unit_id":"user_id";
        String label=q.group.equals("unit")?"unit_name":"person";
        String count=events?"COUNT(*)":"COUNT(DISTINCT e."+column+")";
        long total=db.queryForObject("SELECT "+count+" FROM campus_point_event e WHERE e.school_id=1 AND e.month_start=?"+where,
            Long.class,params.toArray());
        int skip=(q.page-1)*SIZE;
        List<Group> groups=List.of();
        List<Event> rows=List.of();
        if(skip<total) {
            String sql=EVENTS+where+VALUED;
            params.add(skip);
            if(events) {
                rows=db.query(sql+"""
                    SELECT * FROM valued ORDER BY created_at DESC,source_type,source_id DESC LIMIT 20 OFFSET ?
                    """,(r,n)->new Event(r.getString("source_type"),r.getLong("source_id"),r.getString("service_code"),
                    r.getString("model_name"),r.getLong("user_id"),r.getString("person"),r.getLong("unit_id"),
                    r.getString("unit_name"),r.getString("outcome"),r.getLong("version_no"),
                    r.getTimestamp("created_at").toInstant().toString(),r.getLong("inputs"),r.getLong("outputs"),
                    points(r.getBigDecimal("settled")),points(r.getBigDecimal("reserved"))),params.toArray());
            } else {
                groups=db.query(sql+"SELECT "+column+",MAX("+label+"),"+SUMS+" FROM valued GROUP BY "+column
                    +" ORDER BY settled DESC,calls DESC,"+column+" LIMIT 20 OFFSET ?",(r,n)->new Group(
                    r.getLong(1),r.getString(2),r.getLong("calls"),r.getLong("successes"),r.getLong("running"),
                    r.getLong("released"),r.getLong("inputs"),r.getLong("outputs"),points(r.getBigDecimal("settled")),
                    points(r.getBigDecimal("reserved"))),params.toArray());
            }
        }
        return new Report(q.month.toString(),q.group,q.page,SIZE,total,groups,rows);
    }
}
