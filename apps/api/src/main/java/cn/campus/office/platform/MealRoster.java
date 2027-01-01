package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.MealDuties.Hall;
import cn.campus.office.platform.MealRotation.*;
import cn.campus.office.platform.MealService.Shift;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class MealRoster {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final MealService meals;
    private final WxInbox inbox;
    MealRoster(OfficeStore store,MealService meals,WxInbox inbox) {
        this.store=store; this.db=store.db; this.meals=meals; this.inbox=inbox;
    }

    record Requirement(long id,int version,long hallId,String date,String meal,int leaders,int teachers,
                       int assignedLeaders,int assignedTeachers,int missingLeaders,int missingTeachers,
                       boolean notified,boolean canNotify,boolean canClose) {}
    record Summary(int services,int covered,int vacancies,int planned,int due,int submitted,int onTime,int missed,
                   int overdue,int abnormal,int closed,int changes,int reminders) {}
    record Ledger(String month,String today,Long hallId,List<Requirement> requirements,List<Shift> shifts,Summary summary) {}
    record Gap(long hallId,String date) {}
    private record ServiceDay(long id,int version,long hall,Slot slot,int leaders,int teachers,boolean notified) {}

    private List<ServiceDay> calendar(long hall,LocalDate from,LocalDate through) {
        return db.query("""
            SELECT id,version_no,service_day,meal,leaders,teachers,notified_at IS NOT NULL
            FROM campus_meal_requirement WHERE school_id=1 AND hall_id=? AND active_slot=1
              AND service_day BETWEEN ? AND ? ORDER BY service_day,meal
            """,(r,n)->new ServiceDay(r.getLong(1),r.getInt(2),hall,new Slot(r.getObject(3,LocalDate.class),r.getString(4)),
                    r.getInt(5),r.getInt(6),r.getBoolean(7)),hall,from,through);
    }

    private static Map<Slot,Counts> counts(List<Shift> rows) {
        var result=new HashMap<Slot,Counts>();
        for(Shift row:rows) {
            if(row.state().equals("cancelled") || row.conflict()) continue;
            var key=new Slot(LocalDate.parse(row.date()),row.meal());
            result.put(key,result.getOrDefault(key,new Counts(0,0)).add(row.post()));
        }
        return result;
    }
    private List<Requirement> requirements(Hall h,LocalDate start,LocalDate end,List<Shift> rows,LocalDate today) {
        var counts=counts(rows);
        var occupied=new HashSet<Slot>();
        for(Shift row:rows) if(!row.state().equals("cancelled"))
            occupied.add(new Slot(LocalDate.parse(row.date()),row.meal()));
        return calendar(h.id(),start,end).stream().map(c->{
            var assigned=counts.getOrDefault(c.slot,new Counts(0,0));
            int a=Math.max(c.leaders-assigned.leaders(),0),b=Math.max(c.teachers-assigned.teachers(),0);
            boolean current=!c.slot.date().isBefore(today);
            return new Requirement(c.id,c.version,c.hall,c.slot.date().toString(),c.slot.meal(),c.leaders,c.teachers,
                assigned.leaders(),assigned.teachers(),a,b,c.notified,
                current && h.canSupervise() && !c.notified && a+b>0,current && h.canPlan() && !occupied.contains(c.slot));
        }).toList();
    }
    static Summary summarize(List<Requirement> calendar,List<Shift> rows) {
        int covered=0,vacancies=0,planned=0,submitted=0,onTime=0,missed=0,overdue=0,abnormal=0,closed=0,changes=0,reminders=0;
        for(var item:calendar) {
            int gaps=item.missingLeaders+item.missingTeachers;
            if(gaps==0) covered++;
            vacancies+=gaps;
        }
        for(Shift row:rows) {
            if(row.state().equals("cancelled")) continue;
            planned++;
            changes+=row.changes();
            reminders+=row.reminders();
            if(row.state().equals("missed")) missed++;
            else if(row.overdue()) overdue++;
            if(!row.submittedAt().isEmpty()) {
                submitted++;
                if(!row.lateSubmitted()) onTime++;
            }
            if(row.state().equals("abnormal")) {
                abnormal++;
                if("done".equals(row.caseState())) closed++;
            }
        }
        return new Summary(calendar.size(),covered,vacancies,planned,submitted+missed+overdue,submitted,onTime,
            missed,overdue,abnormal,closed,changes,reminders);
    }

    Ledger ledger(Account actor,String month,Long hallId) {
        if(!month.matches("20[0-9]{2}-(0[1-9]|1[0-2])")) throw invalid("请选择有效的台账月份");
        var m=YearMonth.parse(month);
        Hall h=hallId==null?null:meals.hall(actor,hallId);
        var now=MealRules.now();
        var rows=meals.period(actor,h,m.atDay(1),m.atEndOfMonth(),now);
        var req=h==null?List.<Requirement>of():requirements(h,m.atDay(1),m.atEndOfMonth(),rows,now.toLocalDate());
        var summary=summarize(req,rows);
        // A school administrator can count resolutions but cannot open individual incident reports.
        if(h!=null && actor.has("super_admin") && summary.abnormal>0) {
            int closed=Math.toIntExact(store.count("""
                SELECT COUNT(*) FROM campus_meal_shift s JOIN campus_food_case c ON c.school_id=s.school_id AND c.id=s.case_id
                WHERE s.school_id=1 AND s.hall_id=? AND s.service_day BETWEEN ? AND ? AND c.state='done'
                """,h.id(),m.atDay(1),m.atEndOfMonth()));
            summary=new Summary(summary.services,summary.covered,summary.vacancies,summary.planned,summary.due,summary.submitted,
                summary.onTime,summary.missed,summary.overdue,summary.abnormal,closed,summary.changes,summary.reminders);
        }
        return new Ledger(month,now.toLocalDate().toString(),hallId,req,rows,summary);
    }

    Result publish(Account actor,Map<String,Object> data) {
        var now=MealRules.now();
        var plan=MealRotation.parse(data,now.toLocalDate());
        var hall=meals.hall(actor,plan.hall());
        if(!hall.canPlan()) throw forbidden();
        byte[] hash=OfficeStore.digest(plan.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
        var previous=db.query("""
            SELECT request_hash,services,created_count,vacancies FROM campus_meal_rotation
            WHERE school_id=1 AND planner_id=? AND request_id=?
            """,(rs,n)->{
                if(!Arrays.equals(hash,rs.getBytes(1))) throw conflict("本次轮值请求已用于其他安排");
                return new Result(rs.getInt(2),rs.getInt(3),rs.getInt(4));
            },actor.id(),plan.request());
        if(!previous.isEmpty()) return previous.getFirst();

        var slots=plan.slots();
        if(calendar(hall.id(),plan.start(),plan.end()).stream().anyMatch(r->slots.contains(r.slot)))
            throw conflict("已有开餐安排，请勿重复发布。可直接补排或换班");
        var users=new HashMap<Long,Account>();
        if(!plan.leaderIds().isEmpty() || !plan.teacherIds().isEmpty())
            for(Account user:store.accounts(null)) users.put(user.id(),user);
        validate(users,plan.leaderIds(),"leader");
        validate(users,plan.teacherIds(),"teacher");
        var existing=meals.period(actor,hall,plan.start(),plan.end(),now);
        var batch=plan.arrange(counts(existing),MealAvailability.unavailable(db,plan));
        var result=batch.result();
        db.update("""
            INSERT INTO campus_meal_rotation(school_id,planner_id,request_id,request_hash,services,created_count,vacancies)
            VALUES(1,?,?,?,?,?,?)
            """,actor.id(),plan.request(),hash,result.services(),result.created(),result.vacancies());
        for(var slot:slots) {
            db.update("""
                INSERT INTO campus_meal_requirement(school_id,hall_id,service_day,meal,leaders,teachers,planner_id,request_id)
                VALUES(1,?,?,?,?,?,?,?)
                """,plan.hall(),slot.date(),slot.meal(),plan.leaders(),plan.teachers(),actor.id(),plan.request());
            store.audit(actor.id(),"meal_publish",store.insertedId());
        }
        for(var a:batch.assignments())
            meals.insert(actor,hall.id(),a.slot().date(),a.slot().meal(),a.user(),UUID.randomUUID().toString(),a.post());
        return result;
    }
    private void validate(Map<Long,Account> users,List<Long> ids,String post) {
        for(long id:ids) {
            if(!users.containsKey(id)) throw invalid("轮值名单中有无效人员");
            MealRotation.post(users.get(id),post);
        }
    }

    // Directory, assignment and service writes share the school transaction lock.
    void update(Account actor,long id,String action,Map<String,Object> body) {
        boolean close=action.equals("close");
        var f=new Fields(body);
        if(close) f.only("version","reason"); else f.only("version");
        var target=db.query("""
            SELECT hall_id,service_day FROM campus_meal_requirement WHERE school_id=1 AND id=? AND active_slot=1 FOR UPDATE
            """,(r,n)->new Gap(r.getLong(1),r.getString(2)),id).stream().findFirst().orElseThrow(OfficeError::missing);
        var hall=meals.hall(actor,target.hallId);
        if(close?!hall.canPlan():!hall.canSupervise()) throw forbidden();
        var day=LocalDate.parse(target.date);
        var now=MealRules.now();
        var rows=meals.period(actor,hall,day,day,now);
        var req=requirements(hall,day,day,rows,now.toLocalDate()).stream().filter(r->r.id==id)
            .findFirst().orElseThrow(OfficeError::missing);
        if(f.id("version")!=req.version) throw conflict("该餐排班已调整，请刷新后重试");
        if(close) {
            if(!req.canClose) throw conflict("只能停开当日或未来没有有效班次的餐次");
            db.update("""
                UPDATE campus_meal_requirement SET closed_at=UTC_TIMESTAMP(3),closed_by=?,reason=?,version_no=version_no+1
                WHERE school_id=1 AND id=?
                """,actor.id(),f.text("reason",200),id);
            store.audit(actor.id(),"meal_close",id);
            return;
        }
        if(!req.canNotify) throw conflict("当前没有可通知的空缺，或本轮已通知");
        var planners=db.queryForList("""
            SELECT user_id FROM campus_food_effective WHERE school_id=1 AND hall_id=? AND duty='inspect'
            """,Long.class,hall.id());
        if(planners.isEmpty()) throw conflict("该食堂暂无在岗食品安全员，请先联系管理员配置");
        db.update("UPDATE campus_meal_requirement SET notified_at=UTC_TIMESTAMP(3),notified_by=? WHERE school_id=1 AND id=?",
            actor.id(),id);
        String meal=switch(req.meal) {case "breakfast" -> "早餐";case "lunch" -> "午餐";default -> "晚餐";};
        inbox.addAll(planners,"meal",id,"gap-"+id+"-"+req.version,"todo","陪餐缺岗",
            req.date+" "+meal+"请补排陪餐人员");
        store.audit(actor.id(),"meal_gap",id);
    }

    // A gap is not a shift. A forwarded or stale message must never resolve to a same-numbered shift.
    static Gap gap(OfficeStore store,Account actor,long id,String key) {
        if(!key.startsWith("gap-") || !FoodFlow.member(actor)) return null;
        return store.db.query("""
            SELECT r.hall_id,r.service_day FROM campus_meal_requirement r
            JOIN campus_food_effective d ON d.school_id=r.school_id AND d.hall_id=r.hall_id
              AND d.duty='inspect' AND d.user_id=?
            WHERE r.school_id=1 AND r.id=? AND r.active_slot=1 AND r.notified_at IS NOT NULL
              AND r.service_day>=? AND CONCAT('gap-',r.id,'-',r.version_no)=?
              AND EXISTS (
                SELECT 1 FROM (
                    SELECT 'leader' AS post UNION ALL SELECT 'teacher'
                ) posts WHERE IF(posts.post='leader',r.leaders,r.teachers) > (
                    SELECT COUNT(*) FROM campus_meal_shift s WHERE s.school_id=r.school_id
                      AND s.hall_id=r.hall_id AND s.service_day=r.service_day AND s.meal=r.meal
                      AND s.state<>'cancelled' AND s.duty_post=posts.post
                      AND (s.state<>'scheduled' OR NOT
            """+MealAvailability.ABSENT+"""
                      )
                )
              )
            """,(rs,n)->new Gap(rs.getLong(1),rs.getString(2)),actor.id(),id,AnnouncementRules.today(),key)
            .stream().findFirst().orElse(null);
    }
}
