package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import cn.campus.office.platform.MealRotation.Slot;

/** Only the overlap flag leaves this layer. Never send leave or travel details to the canteen. */
final class MealAvailability {
    private MealAvailability() {}
    // Leave times and meal slots are school-local. A trip blocks the inclusive days after final approval.
    static final String ABSENT="""
        (EXISTS (SELECT 1 FROM campus_leave l WHERE l.school_id=1 AND l.owner_id=s.user_id
            AND l.state IN ('approved','closing','closed')
            AND l.start_at<TIMESTAMP(s.service_day,CASE s.meal WHEN 'breakfast' THEN '08:00:00' WHEN 'lunch' THEN '12:30:00' ELSE '18:30:00' END)
            AND IF(l.state='closed',l.actual_end,l.end_at)>TIMESTAMP(s.service_day,CASE s.meal WHEN 'breakfast' THEN '07:00:00' WHEN 'lunch' THEN '11:30:00' ELSE '17:30:00' END))
         OR EXISTS (SELECT 1 FROM campus_travel t WHERE t.school_id=1 AND t.owner_id=s.user_id
            AND t.abandoned=0 AND t.state NOT IN ('pending','finance','leader','rejected','cancelled')
            AND s.service_day BETWEEN t.start_day AND t.end_day))
        """;
    static boolean absent(JdbcTemplate db,long user,LocalDate day,String meal) {
        return Boolean.TRUE.equals(db.queryForObject("SELECT "+ABSENT+
            " FROM (SELECT ? user_id, CAST(? AS DATE) service_day, ? meal) s",Boolean.class,user,day,meal));
    }
    static Map<Slot,Set<Long>> unavailable(JdbcTemplate db,MealRotation plan) {
        var blocked=new HashMap<Slot,Set<Long>>();
        var users=new ArrayList<>(plan.leaderIds());
        users.addAll(plan.teacherIds());
        if(users.isEmpty()) return blocked;
        String slots=plan.slots().stream().map(s->"[\""+s.date()+"\",\""+s.meal()+"\"]").toList().toString();
        String sql="""
            SELECT s.user_id,s.service_day,s.meal FROM (
              SELECT u.user_id,d.service_day,d.meal FROM JSON_TABLE(?, '$[*]' COLUMNS(user_id BIGINT PATH '$')) u
              CROSS JOIN JSON_TABLE(?, '$[*]' COLUMNS(service_day DATE PATH '$[0]',meal VARCHAR(12) PATH '$[1]')) d
            ) s WHERE EXISTS (SELECT 1 FROM campus_meal_shift m WHERE m.school_id=1 AND m.service_day=s.service_day
              AND m.meal=s.meal AND m.active_user=s.user_id) OR
            """+ABSENT;
        db.query(sql,r->{
            var slot=new Slot(r.getObject(2,LocalDate.class),r.getString(3));
            blocked.computeIfAbsent(slot,k->new HashSet<>()).add(r.getLong(1));
        },users.toString(),slots);
        return blocked;
    }
}
