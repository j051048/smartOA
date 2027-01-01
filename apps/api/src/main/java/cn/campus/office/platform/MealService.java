package cn.campus.office.platform;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import java.time.*;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.support.TransactionTemplate;
import cn.campus.office.platform.MealDuties.Hall;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class MealService {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final MealDuties duties;
    private final FoodService food;
    private final WxInbox inbox;
    private final TransactionTemplate tx;

    MealService(OfficeStore store,MealDuties duties,FoodService food,WxInbox inbox,TransactionTemplate tx) {
        this.store=store; db=store.db; this.duties=duties; this.food=food; this.inbox=inbox; this.tx=tx;
    }
    record Shift(long id,int version,long hallId,String hall,String date,String meal,String state,long userId,String person,
                 boolean mine,boolean todo,boolean overdue,int reminders,boolean canSubmit,boolean canRemind,boolean canCancel,
                 String submittedAt,Long caseId,String caseNo,String caseState,
                 String post,int changes,boolean lateSubmitted,boolean conflict) {}
    record Board(String today,List<Hall> halls,List<MealDuties.Person> people,List<Shift> shifts) {}
    record Detail(@JsonUnwrapped Shift shift,String note,List<RepairOrders.Proof> files) {}
    private record Entry(long id,int version,long hall,long user,String person,MealRules rule,String submitted,
                         Long linked,String no,String stage,int reminders,boolean manual,String post,int changes,boolean blocked) {
        Shift row(Account actor,Hall h,LocalDateTime now) {
            var day=now.toLocalDate();
            boolean mine=user==actor.id();
            if(!mine && !h.canPlan() && !h.canSupervise()) throw forbidden();
            boolean todo=mine && rule.today(day), identity=mine || h.canPlan();
            boolean incident=linked!=null && (mine || h.canSupervise());
            boolean late=!submitted.isEmpty() && !Instant.parse(submitted).atZone(AnnouncementRules.ZONE)
                .toLocalDateTime().isBefore(rule.day().atTime(MealRules.ends(rule.meal())));
            return new Shift(id,version,hall,h.name(),rule.day().toString(),rule.meal(),rule.status(day),
                identity?user:0,identity?person:"",mine,todo,rule.late(now),reminders,todo && !blocked,
                !mine && h.canSupervise() && !manual && !blocked && rule.today(day),h.canPlan() && rule.planned(day),submitted,
                incident?linked:null,incident?no:"",incident?stage:"",post,changes,late,blocked);
        }
    }
    private static final String SELECT="""
        SELECT s.id,s.version_no,s.hall_id,s.user_id,u.display_name,s.service_day,s.meal,s.state,s.submitted_at,
            s.case_id,c.case_no,c.state case_state,s.duty_post,
            (s.state='scheduled' AND
        """+MealAvailability.ABSENT+"""
            ) AS blocked,
            (SELECT COUNT(*) FROM campus_meal_event e WHERE e.school_id=s.school_id AND e.shift_id=s.id
              AND e.action_code='change') AS changes,
            (SELECT COUNT(*) FROM campus_meal_event e WHERE e.school_id=s.school_id AND e.shift_id=s.id
              AND e.version_no=s.version_no-IF(s.state='scheduled',0,1)
              AND e.action_code IN ('remind','auto')) AS reminders,
            EXISTS(SELECT 1 FROM campus_meal_event e WHERE e.school_id=s.school_id AND e.shift_id=s.id
              AND e.version_no=s.version_no AND e.action_code='remind') AS manual
        FROM campus_meal_shift s JOIN campus_user u ON u.school_id=s.school_id AND u.id=s.user_id
        LEFT JOIN campus_food_case c ON c.school_id=s.school_id AND c.id=s.case_id
        WHERE s.school_id=1
        """;
    private static Entry read(ResultSet r,int n) throws SQLException {
        var at=r.getTimestamp("submitted_at");
        return new Entry(r.getLong("id"),r.getInt("version_no"),r.getLong("hall_id"),r.getLong("user_id"),
            r.getString("display_name"),new MealRules(r.getObject("service_day",LocalDate.class),r.getString("meal"),r.getString("state")),
            at==null?"":at.toInstant().toString(),r.getObject("case_id")==null?null:r.getLong("case_id"),
            r.getString("case_no"),r.getString("case_state"),r.getInt("reminders"),r.getBoolean("manual"),
            r.getString("duty_post"),r.getInt("changes"),r.getBoolean("blocked"));
    }
    private Entry get(long id,boolean lock) {
        if(lock) db.queryForList("SELECT id FROM campus_meal_shift WHERE school_id=1 AND id=? FOR UPDATE",Long.class,id);
        return db.query(SELECT+" AND s.id=?",MealService::read,id).stream().findFirst().orElseThrow(OfficeError::missing);
    }
    Hall hall(Account actor,long id) {
        return duties.halls(actor).stream().filter(h->h.id()==id).findFirst().orElseThrow(OfficeError::forbidden);
    }
    private List<Shift> list(Account actor,List<Hall> halls,LocalDateTime now,boolean desk) {
        var index=new HashMap<Long,Hall>();
        for(var h:halls) index.put(h.id(),h);
        String filter=desk?" AND s.user_id=? AND s.state='scheduled' AND s.service_day=?":"""
            AND (s.user_id=? OR ? OR EXISTS(SELECT 1 FROM campus_food_effective d WHERE d.school_id=s.school_id
                AND d.hall_id=s.hall_id AND d.user_id=? AND d.duty IN ('inspect','lead')))
            """;
        return db.query(SELECT+filter+" ORDER BY s.service_day DESC,s.meal,s.id DESC",MealService::read,
            desk?new Object[]{actor.id(),now.toLocalDate()}:new Object[]{actor.id(),actor.has("super_admin"),actor.id()})
            .stream().map(i->i.row(actor,index.get(i.hall),now)).toList();
    }
    List<Shift> period(Account actor,Hall selected,LocalDate from,LocalDate through,LocalDateTime now) {
        var index=new HashMap<Long,Hall>();
        if(selected==null) for(var h:duties.halls(actor)) index.put(h.id(),h);
        else {
            if(!selected.canPlan() && !selected.canSupervise()) throw forbidden();
            index.put(selected.id(),selected);
        }
        String scope=selected==null?"s.user_id=?":"s.hall_id=?";
        return db.query(SELECT+" AND "+scope+" AND s.service_day BETWEEN ? AND ? ORDER BY s.service_day,s.meal,s.id",
                MealService::read,selected==null?actor.id():selected.id(),from,through)
            .stream().map(i->i.row(actor,index.get(i.hall),now)).toList();
    }
    List<Shift> desk(Account actor) {
        if(!FoodFlow.member(actor)) return List.of();
        return list(actor,duties.halls(actor),MealRules.now(),true);
    }
    List<Shift> history(Account actor) {
        if(!FoodFlow.member(actor)) return List.of();
        return list(actor,duties.halls(actor),MealRules.now(),false);
    }
    Board board(Account actor,boolean personal) {
        var halls=duties.halls(actor);
        var now=MealRules.now();
        if(personal) return new Board(now.toLocalDate().toString(),halls,List.of(),
            period(actor,null,LocalDate.of(2000,1,1),LocalDate.of(2099,12,31),now));
        return new Board(now.toLocalDate().toString(),halls,halls.stream().anyMatch(Hall::canPlan)?duties.people():List.of(),
            list(actor,halls,now,false));
    }

    Detail detail(Account actor,long id) {
        var item=get(id,false);
        var row=item.row(actor,hall(actor,item.hall),MealRules.now());
        if(!row.mine || row.submittedAt.isEmpty()) return new Detail(row,"",List.of());
        String note=db.queryForObject("SELECT record_note FROM campus_meal_shift WHERE school_id=1 AND id=?",String.class,id);
        String source=item.linked==null?"""
            SELECT upload_id FROM campus_meal_file WHERE school_id=1 AND shift_id=?
            """:"""
            SELECT f.upload_id FROM campus_food_file f JOIN campus_food_event e ON e.school_id=f.school_id AND e.id=f.event_id
            WHERE e.school_id=1 AND e.case_id=? AND e.action_code='create'
            """;
        var files=db.query("SELECT id,file_name,file_size FROM campus_upload WHERE school_id=1 AND owner_id=? AND id IN ("+
                source+") ORDER BY id",(r,n)->new RepairOrders.Proof(r.getLong(1),r.getString(2),r.getInt(3)),
                actor.id(),item.linked==null?id:item.linked);
        return new Detail(row,note,files);
    }
    private void event(Entry i,String action,Account actor,String reason) {
        db.update("""
            INSERT INTO campus_meal_event(school_id,shift_id,version_no,action_code,actor_id,user_id,reason)
            VALUES(1,?,?,?,?,?,?)
            """,i.id,i.version,action,actor==null?null:actor.id(),i.user,reason);
        if(actor!=null) store.audit(actor.id(),"meal_"+action,i.id);
    }
    private String assignable(long user,LocalDate day,String meal,String requested) {
        String post=MealRotation.post(store.user(user),requested);
        if(store.count("""
            SELECT COUNT(*) FROM campus_meal_shift WHERE school_id=1 AND service_day=? AND meal=? AND active_user=?
            """,day,meal,user)>0) throw conflict("该人员在同一天的这一餐次已有排班");
        if(MealAvailability.absent(db,user,day,meal)) throw conflict("该人员有已批准的请假或出差，请另选陪餐人");
        return post;
    }
    private void send(Entry i,String action,boolean todo,String summary) {
        inbox.add(i.user,"meal",i.id,"meal-"+i.version+"-"+action,todo?"todo":"progress",
            todo?"陪餐待办":"陪餐安排",summary);
    }
    private void assigned(Entry i) {
        if(i.rule.today(AnnouncementRules.today())) send(i,"today",true,"请填写今天的陪餐记录");
        else send(i,"scheduled",false,"请查看新的陪餐安排");
    }
    Detail plan(Account actor,Map<String,Object> body) {
        var input=MealRules.Plan.parse(body,AnnouncementRules.today());
        if(!hall(actor,input.hall()).canPlan()) throw forbidden();
        var existing=db.query("""
            SELECT id,hall_id,original_user,service_day,meal,duty_post FROM campus_meal_shift
            WHERE school_id=1 AND planner_id=? AND request_id=?
            """,(r,n)->{
                if(r.getLong(2)!=input.hall() || r.getLong(3)!=input.user() || !r.getObject(4,LocalDate.class).equals(input.day())
                    || !r.getString(5).equals(input.meal()) || !input.post().isEmpty() && !input.post().equals(r.getString(6)))
                    throw conflict("排班请求号已用于其他安排");
                return r.getLong(1);
            },actor.id(),input.request());
        if(!existing.isEmpty()) return detail(actor,existing.getFirst());
        var post=assignable(input.user(),input.day(),input.meal(),input.post());
        long id=insert(actor,input.hall(),input.day(),input.meal(),input.user(),input.request(),post);
        changed(input.hall(),input.day(),input.meal());
        return detail(actor,id);
    }

    // Rotation and single assignment share the exact same transactional history and outbox.
    long insert(Account actor,long hall,LocalDate day,String meal,long user,String request,String post) {
        db.update("""
            INSERT INTO campus_meal_shift(school_id,hall_id,service_day,meal,user_id,planner_id,request_id,original_user,duty_post)
            VALUES(1,?,?,?,?,?,?,?,?)
            """,hall,day,meal,user,actor.id(),request,user,post);
        var i=get(store.insertedId(),false);
        event(i,"plan",actor,"安排陪餐");
        assigned(i);
        return i.id;
    }
    private void changed(long hall,LocalDate day,String meal) {
        db.update("""
            UPDATE campus_meal_requirement SET version_no=version_no+1,notified_at=NULL,notified_by=NULL
            WHERE school_id=1 AND hall_id=? AND service_day=? AND meal=? AND active_slot=1
            """,hall,day,meal);
    }

    Detail act(Account actor,long id,String action,Map<String,Object> body) {
        var i=get(id,true);
        var h=hall(actor,i.hall);
        var now=MealRules.now();
        var row=i.row(actor,h,now);
        var f=new Fields(body);
        if(f.id("version")!=i.version) throw conflict("排班已更新，请刷新后核对");
        switch(action) {
            case "submit" -> {
                if(!row.mine) throw forbidden();
                if(i.blocked) throw conflict("本班与已批准的请假或出差冲突，请联系排班员换班");
                if(!row.canSubmit) throw conflict("仅可在排班当天填写本人的未完成记录");
                var report=MealRules.Report.parse(f);
                Long incident=null;
                if(report.abnormal()) {
                    incident=food.fromMeal(actor,id,i.hall,report.note(),report.photos()).row().id();
                } else {
                    for(long file:report.photos()) {
                        SitePhotos.lockRecord(store,actor.id(),file);
                        db.update("INSERT INTO campus_meal_file(school_id,shift_id,upload_id) VALUES(1,?,?)",id,file);
                    }
                }
                db.update("""
                    UPDATE campus_meal_shift SET record_note=?,submitted_at=UTC_TIMESTAMP(3),case_id=?,state=?,version_no=version_no+1
                    WHERE school_id=1 AND id=?
                    """,report.note(),incident,report.abnormal()?"abnormal":"submitted",id);
                event(get(id,false),action,actor,report.abnormal()?"异常已转食安核实":"陪餐记录已提交");
            }
            case "cancel","change" -> {
                if(!h.canPlan()) throw forbidden();
                if(!row.canCancel) throw conflict("不能调整历史、已填报或已取消的班次");
                String reason=f.text("reason",200);
                boolean change=action.equals("change");
                if(change) {
                    f.only("version","reason","userId");
                    var target=f.id("userId");
                    assignable(target,i.rule.day(),i.rule.meal(),i.post);
                    db.update("UPDATE campus_meal_shift SET user_id=?,version_no=version_no+1 WHERE school_id=1 AND id=?",target,id);
                } else {
                    f.only("version","reason");
                    db.update("UPDATE campus_meal_shift SET state='cancelled',version_no=version_no+1 WHERE school_id=1 AND id=?",id);
                }
                var updated=get(id,false);
                changed(i.hall,i.rule.day(),i.rule.meal());
                event(updated,action,actor,reason);
                send(i,"removed",false,"本次陪餐安排已取消");
                if(change) assigned(updated);
            }
            case "remind" -> {
                f.only("version");
                if(!h.canSupervise() || row.mine) throw forbidden();
                if(!row.canRemind) throw conflict("仅能催办当天待填的班次，同一班次不能重复催办");
                event(i,action,actor,"人工催办");
                send(i,action,true,"请及时完成本次陪餐记录");
            }
            default -> throw invalid("未知排班操作");
        }
        return detail(actor,id);
    }

    static boolean messageVisible(OfficeStore store,Account actor,long id,String key,boolean todo) {
        if(!FoodFlow.member(actor) || key.endsWith("-removed")) return false;
        if(key.startsWith("gap-")) return MealRoster.gap(store,actor,id,key)!=null;
        return store.db.query("""
            SELECT s.user_id,s.version_no,s.service_day,s.state,COALESCE(d.duty,''),
            """+MealAvailability.ABSENT+"""
            FROM campus_meal_shift s LEFT JOIN campus_food_effective d ON d.school_id=s.school_id
            AND d.hall_id=s.hall_id AND d.user_id=? WHERE s.school_id=1 AND s.id=?
            """,(r,n)->{
                if(!key.startsWith("meal-"+r.getInt(2)+"-") || !r.getString(4).equals("scheduled")) return false;
                if(key.endsWith("-replan")) return r.getString(5).equals("inspect") && r.getBoolean(6) &&
                    !r.getObject(3,LocalDate.class).isBefore(AnnouncementRules.today());
                if(key.endsWith("-supervise")) return r.getString(5).equals("lead") && !r.getBoolean(6);
                if(todo && r.getBoolean(6)) return false;
                return r.getLong(1)==actor.id() && (!todo || r.getObject(3,LocalDate.class).equals(AnnouncementRules.today()));
            },actor.id(),id).stream().anyMatch(Boolean::booleanValue);
    }

    // The assignment version scopes both reminder deduplication and stale notification links.
    @Scheduled(initialDelay=5000,fixedDelayString="${campus.meal.scan-ms:60000}")
    void due() {
        var today=AnnouncementRules.today();
        // An absence approved after scheduling needs a substitute, not repeated prompts to write a record.
        var conflicts=db.queryForList("""
            SELECT s.id FROM campus_meal_shift s WHERE s.school_id=1 AND s.state='scheduled'
              AND s.service_day BETWEEN ? AND ? AND EXISTS (
                SELECT 1 FROM campus_food_effective d WHERE d.school_id=1 AND d.hall_id=s.hall_id AND d.duty='inspect'
                  AND NOT EXISTS (SELECT 1 FROM campus_wx_message w WHERE w.school_id=1 AND w.module='meal'
                    AND w.recipient_id=d.user_id AND w.object_id=s.id AND w.event_key=CONCAT('meal-',s.version_no,'-replan')))
              AND
            """+MealAvailability.ABSENT,Long.class,today,today.plusDays(31));
        for(long id:conflicts) tx.executeWithoutResult(status->{
            db.queryForObject("SELECT id FROM campus_school WHERE id=1 FOR SHARE",Long.class);
            var i=get(id,true);
            if(!i.blocked || !i.rule.planned(AnnouncementRules.today())) return;
            var planners=db.queryForList("""
                SELECT user_id FROM campus_food_effective WHERE school_id=1 AND hall_id=? AND duty='inspect'
                """,Long.class,i.hall);
            inbox.addAll(planners,"meal",id,"meal-"+i.version+"-replan","todo","陪餐需换班","排班有冲突，请及时安排替班");
        });
        var ids=db.queryForList("""
            SELECT s.id FROM campus_meal_shift s WHERE s.school_id=1 AND s.state='scheduled' AND s.service_day=?
              AND NOT EXISTS(SELECT 1 FROM campus_meal_event e WHERE e.school_id=s.school_id AND e.shift_id=s.id
                  AND e.version_no=s.version_no AND e.action_code='auto')
              AND (TIME(UTC_TIMESTAMP()+INTERVAL 8 HOUR)>=CASE s.meal WHEN 'breakfast' THEN '08:00:00'
                   WHEN 'lunch' THEN '12:30:00' ELSE '18:30:00' END OR NOT EXISTS(
                     SELECT 1 FROM campus_wx_message w WHERE w.school_id=s.school_id AND w.module='meal'
                       AND w.object_id=s.id AND w.recipient_id=s.user_id AND w.event_key=CONCAT('meal-',s.version_no,'-today')))
            """,Long.class,today);
        for(long id:ids) tx.executeWithoutResult(status->{
            db.queryForObject("SELECT id FROM campus_school WHERE id=1 FOR SHARE",Long.class);
            var i=get(id,true);
            var t=MealRules.now();
            if(!i.rule.today(t.toLocalDate()) || i.blocked || store.count("""
                SELECT COUNT(*) FROM campus_meal_event WHERE school_id=1 AND shift_id=? AND version_no=? AND action_code='auto'
                """,id,i.version)>0) return;
            if(!i.rule.late(t)) {
                assigned(i);
                return;
            }
            event(i,"auto",null,"餐次结束仍未填报");
            send(i,"auto",true,"餐次已结束，请当日补录");
            var leads=db.queryForList("""
                SELECT user_id FROM campus_food_effective WHERE school_id=1 AND hall_id=? AND duty='lead' AND user_id<>?
                """,Long.class,i.hall,i.user);
            inbox.addAll(leads,"meal",i.id,"meal-"+i.version+"-supervise","progress","陪餐超时提醒","请跟进未填报的陪餐安排");
        });
    }
}
