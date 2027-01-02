package cn.campus.office.platform;

import java.math.BigDecimal;
import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.platform.ModelMeter.yuan;

/** Same read-only transaction for totals, breakdowns and the selected page. No prompts or business documents. */
@Service @Profile("local")
class ModelReport {
    private final JdbcTemplate db;
    private final boolean managed;
    ModelReport(OfficeStore store,ModelSettings settings) { db=store.db; managed=settings.companyManaged(); }
    static final int PAGE_SIZE=20;
    static final Set<String> STATES=Set.of("OK","BUSY","TIMEOUT","INVALID","UNAVAILABLE","DISABLED",
        "BUDGET","RUNNING","EXPIRED");
    static final Set<String> RATINGS=Set.of("accurate","partial","wrong","unrated");
    record Stats(String key,long calls,long success,long inputTokens,long outputTokens,String cost,
                 long accurate,long partial,long wrong,long rated,long eligible) {}
    record Charge(String month,long version,String state,long inputPrice,long outputPrice,
                  String held,String settled,String released,String reserved) {}
    static Charge charge(LocalDate month,long version,String state,long inputPrice,long outputPrice,
                         BigDecimal held,BigDecimal settled,BigDecimal reserved) {
        if(month==null)return null;
        return new Charge(YearMonth.from(month).toString(),version,state,inputPrice,outputPrice,
            PointUsage.points(held),PointUsage.points(settled),PointUsage.points(held.subtract(settled).subtract(reserved)),
            PointUsage.points(reserved));
    }
    record Log(long id,String createdAt,String actor,String scene,String slot,String provider,String model,
               String status,int attempt,long latencyMs,long inputTokens,long outputTokens,String cost,
               String rating,String reason,String feedbackAt,String requestId,Charge points) {}
    record Report(String month,long total,int page,int pageSize,Stats summary,List<Stats> byScene,
                  List<Stats> byProvider,List<Log> logs) {}

    static YearMonth month(String value) {
        if(value.isEmpty()) return YearMonth.from(AnnouncementRules.today());
        if(!value.matches("[1-9][0-9]{3}-(0[1-9]|1[0-2])")) throw invalid("月份格式为 YYYY-MM");
        return YearMonth.parse(value);
    }
    private static final String ELIGIBLE="m.status_code='OK' AND m.advice_id IS NOT NULL";
    private static final String SCENE="IF(q.call_id IS NULL,m.scene,'evaluation')";
    private static final String FROM="""
         FROM campus_model_call m
         LEFT JOIN campus_quality_charge q ON q.school_id=m.school_id AND q.call_id=m.id
         LEFT JOIN campus_ai_feedback f ON f.school_id=m.school_id AND f.advice_id=m.advice_id AND m.status_code='OK'
         JOIN campus_user u ON u.school_id=m.school_id AND u.id=m.actor_id
         WHERE m.school_id=1 AND m.month_start=?
         """;
    private List<Stats> totals(String column,String where,List<Object> args) {
        String key=column.isEmpty()?"'all'":column;
        String group=column.isEmpty()?"":" GROUP BY "+column+" ORDER BY COUNT(*) DESC,"+column;
        return db.query("SELECT "+key+"""
            , COUNT(*),SUM(m.status_code='OK'),SUM(m.input_tokens),SUM(m.output_tokens),
              COALESCE(SUM(m.cost_units),0),SUM(f.rating='accurate'),SUM(f.rating='partial'),SUM(f.rating='wrong'),
              COUNT(f.rating),SUM(
            """+ELIGIBLE+") "+where+group,(r,n)->new Stats(r.getString(1),r.getLong(2),r.getLong(3),r.getLong(4),
                r.getLong(5),managed?"0":yuan(r.getBigDecimal(6)),r.getLong(7),r.getLong(8),r.getLong(9),r.getLong(10),r.getLong(11)),
                args.toArray());
    }
    Report report(String requestMonth,String scene,String slot,String status,String rating,int page) {
        var month=month(requestMonth);
        if(page<1 || page>1000000 || !scene.isEmpty() && !ModelSettings.SCENES.contains(scene) && !Set.of("probe","evaluation").contains(scene)
            || !slot.isEmpty() && !ModelSettings.SLOTS.contains(slot) || !status.isEmpty() && !STATES.contains(status)
            || !rating.isEmpty() && !RATINGS.contains(rating)) throw invalid("请核对用量查询条件和页码");
        var params=new ArrayList<Object>();
        params.add(month.atDay(1));
        String scope=FROM;
        if(!scene.isEmpty()) { scope+=" AND "+SCENE+"=?"; params.add(scene); }
        if(!slot.isEmpty()) {
            if(managed) throw invalid("学校统一服务仅支持按场景查询");
            scope+=" AND m.provider_slot=?"; params.add(slot);
        }
        if(!status.isEmpty()) { scope+=" AND m.status_code=?"; params.add(status); }
        if(!rating.isEmpty()) {
            scope+=" AND "+ELIGIBLE;
            if("unrated".equals(rating)) scope+=" AND f.rating IS NULL";
            else { scope+=" AND f.rating=?"; params.add(rating); }
        }
        var summary=totals("",scope,params).getFirst();
        var byScene=totals(SCENE,scope,params);
        List<Stats> byProvider=managed?List.of():totals("m.provider_slot",scope,params);
        params.add(PAGE_SIZE); params.add((page-1)*PAGE_SIZE);
        String pageSql="""
            SELECT m.id,m.created_at,u.display_name,IF(q.call_id IS NULL,m.scene,'evaluation') AS log_scene,m.provider_slot,m.provider_name,m.model_name,m.status_code,
                m.attempt,m.latency_ms,m.input_tokens,m.output_tokens,m.cost_units,f.rating,f.feedback_reason,f.feedback_at,m.advice_id
            """+scope+" ORDER BY m.id DESC LIMIT ? OFFSET ?";
        if(managed)pageSql="WITH log_page AS ("+pageSql+"), "+PointUsage.CALL_POINTS+"""
            SELECT l.*,v.month_start,v.version_no,v.outcome,v.input_price,v.output_price,v.hold_units,v.settled,v.reserved
            FROM log_page l LEFT JOIN valued v ON v.final_call_id=l.id AND v.source_id=l.advice_id
            ORDER BY l.id DESC
            """;
        var logs=db.query(pageSql,(r,n)->{
                var feedback=r.getTimestamp(16);
                var points=managed?charge(r.getObject("month_start",LocalDate.class),r.getLong("version_no"),
                    r.getString("outcome"),r.getLong("input_price"),r.getLong("output_price"),
                    r.getBigDecimal("hold_units"),r.getBigDecimal("settled"),r.getBigDecimal("reserved")):null;
                return new Log(r.getLong(1),r.getTimestamp(2).toInstant().toString(),r.getString(3),r.getString(4),
                    managed?"default":r.getString(5),managed?"":r.getString(6),managed?"":r.getString(7),r.getString(8),r.getInt(9),r.getLong(10),
                    r.getLong(11),r.getLong(12),managed?"0":yuan(r.getBigDecimal(13)),r.getString(14),r.getString(15),
                    feedback==null?null:feedback.toInstant().toString(),r.getString(17),points);
            },params.toArray());
        return new Report(month.toString(),summary.calls,page,PAGE_SIZE,summary,byScene,byProvider,logs);
    }
}
