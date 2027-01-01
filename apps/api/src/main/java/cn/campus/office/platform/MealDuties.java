package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.annotation.Transactional;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

/** School directory writes hold the same school row lock as approval routing. */
@Service @Profile("local")
class MealDuties {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final FoodService food;
    private static final Map<String,String> LABELS=Map.of("inspect","食品安全员","fix","食堂负责人","review","食安总监","lead","校级督办");
    MealDuties(OfficeStore store,FoodService food) { this.store=store; db=store.db; this.food=food; }

    record Hall(long id,String name,boolean canPlan,boolean canSupervise) {}
    record Person(long id,String name,String unit,String username,boolean canLead,boolean canTeach) {}
    record Duty(long hallId,long userId,String person,String duty,boolean active,Long agentId,String agent,
                String start,String end,boolean delegated) {}
    record Change(String actor,String hall,String summary,String reason,String createdAt) {}
    record Roles(String today,long version,List<Hall> halls,List<Person> people,List<Duty> duties,List<Change> history) {}

    static void admin(Account actor) { if(!actor.enabled() || !actor.has("super_admin")) throw forbidden(); }
    static void member(Account actor) { if(!FoodFlow.member(actor)) throw forbidden(); }
    List<Hall> halls(Account actor) {
        boolean root=actor.has("super_admin");
        if(!root) member(actor);
        return db.query("""
            SELECT h.id,h.name,COALESCE(d.duty,'') FROM campus_food_hall h
            LEFT JOIN campus_food_effective d ON d.school_id=h.school_id AND d.hall_id=h.id AND d.user_id=?
            WHERE h.school_id=1 ORDER BY h.id
            """,(r,n)->new Hall(r.getLong(1),r.getString(2),root || r.getString(3).equals("inspect"),
                Set.of("lead","inspect").contains(r.getString(3))),actor.id());
    }
    List<Person> people() {
        return store.accounts(null).stream().filter(FoodFlow::member)
            .map(a->new Person(a.id(),a.name(),a.unitName(),a.username(),MealRotation.leader(a),a.has("teacher"))).toList();
    }
    private long version() {
        return 1+store.count("SELECT COALESCE(MAX(version_no),0) FROM campus_food_authorization WHERE school_id=1");
    }
    private List<Duty> list() {
        return db.query("""
            SELECT d.hall_id,d.user_id,u.display_name,d.duty,e.user_id IS NOT NULL,p.agent_id,a.display_name,
              p.start_day,p.end_day,COALESCE(e.user_id=p.agent_id,0)
            FROM campus_food_duty d JOIN campus_user u ON u.school_id=d.school_id AND u.id=d.user_id
            LEFT JOIN campus_food_effective e ON e.school_id=d.school_id AND e.hall_id=d.hall_id AND e.owner_id=d.user_id
            LEFT JOIN campus_food_proxy p ON p.school_id=d.school_id AND p.hall_id=d.hall_id AND p.owner_id=d.user_id
              AND p.end_day>=?
            LEFT JOIN campus_user a ON a.school_id=p.school_id AND a.id=p.agent_id
            WHERE d.school_id=1 ORDER BY d.hall_id,d.duty,d.user_id
            """,(r,n)->new Duty(r.getLong(1),r.getLong(2),r.getString(3),r.getString(4),r.getBoolean(5),
            r.getObject(6)==null?null:r.getLong(6),Objects.toString(r.getString(7),""),
            Objects.toString(r.getString(8),""),Objects.toString(r.getString(9),""),r.getBoolean(10)),AnnouncementRules.today());
    }
    Roles roles(Account actor) {
        admin(actor);
        var changes=db.query("""
            SELECT u.display_name,h.name,a.summary,a.reason,a.created_at FROM campus_food_authorization a
            JOIN campus_food_hall h ON h.school_id=a.school_id AND h.id=a.hall_id
            JOIN campus_user u ON u.school_id=a.school_id AND u.id=a.actor_id
            WHERE a.school_id=1 ORDER BY version_no DESC LIMIT 100
            """,(r,n)->new Change(r.getString(1),r.getString(2),r.getString(3),r.getString(4),r.getTimestamp(5).toInstant().toString()));
        return new Roles(AnnouncementRules.today().toString(),version(),halls(actor),people(),list(),changes);
    }
    static void checkDirectory(OfficeStore store,Account proposed) {
        if(FoodFlow.member(proposed) && store.count("""
            SELECT COUNT(*) FROM campus_meal_shift WHERE school_id=1 AND user_id=? AND state='scheduled'
              AND service_day>=? AND ((duty_post='leader' AND ?=0) OR (duty_post='teacher' AND ?=0))
            """,proposed.id(),AnnouncementRules.today(),MealRotation.leader(proposed),proposed.has("teacher"))>0)
            throw conflict("请先调整该人员待完成的陪餐岗位，再变更角色");
        if(FoodFlow.member(proposed)) return;
        var id=proposed.id();
        if(store.count("SELECT COUNT(*) FROM campus_food_duty WHERE school_id=1 AND user_id=?",id)>0 ||
           store.count("SELECT COUNT(*) FROM campus_food_proxy WHERE school_id=1 AND agent_id=? AND end_day>=?",id,AnnouncementRules.today())>0)
            throw conflict("请先在食安岗位中交接职责或结束代理");
        if(store.count("SELECT COUNT(*) FROM campus_meal_shift WHERE school_id=1 AND user_id=? AND state='scheduled' AND service_day>=?",
            id,AnnouncementRules.today())>0) throw conflict("请先调整或取消该人员待完成的陪餐排班");
    }

    private Account available(long hall,long user) {
        var a=store.user(user);
        member(a);
        if(store.count("SELECT COUNT(*) FROM campus_food_duty WHERE school_id=1 AND hall_id=? AND user_id=?",hall,user)>0 ||
           store.count("SELECT COUNT(*) FROM campus_food_proxy WHERE school_id=1 AND hall_id=? AND agent_id=?",hall,user)>0)
            throw conflict("该人员在本食堂已有岗位或代理安排");
        return a;
    }
    static void period(LocalDate day,LocalDate from,LocalDate until) {
        if(from.isBefore(day) || until.isBefore(from) || until.isAfter(from.plusDays(365)))
            throw invalid("代理从今日或以后开始，结束日不得早于开始日，最长 366 天");
    }
    Roles configure(Account actor,Map<String,Object> data) {
        admin(actor);
        var f=new Fields(data);
        long hall=f.id("hallId"),owner=f.id("userId"),v=f.id("version");
        String action=f.text("action",12),reason=f.text("reason",200);
        if(v!=version()) throw conflict("食安岗位已更新，请刷新后重试");
        if(store.count("SELECT COUNT(*) FROM campus_food_hall WHERE school_id=1 AND id=?",hall)==0) throw invalid("请选择有效食堂");
        var today=AnnouncementRules.today();
        db.update("DELETE FROM campus_food_proxy WHERE school_id=1 AND hall_id=? AND end_day<?",hall,today);
        var current=list().stream().filter(d->d.hallId==hall && d.userId==owner).findFirst().orElse(null);
        if(!"grant".equals(action) && current==null) throw conflict("该岗位已变化，请刷新后重试");
        String summary;
        Long target=null;
        long notify=0;
        switch(action) {
            case "grant" -> {
                f.only("version","action","hallId","userId","duty","reason");
                String duty=f.text("duty",12);
                if(!LABELS.containsKey(duty)) throw invalid("请选择有效食安岗位");
                var a=available(hall,owner);
                db.update("INSERT INTO campus_food_duty(school_id,hall_id,user_id,duty) VALUES(1,?,?,?)",hall,owner,duty);
                summary="授权"+a.name()+"担任"+LABELS.get(duty);
                notify=owner;
            }
            case "delegate" -> {
                f.only("version","action","hallId","userId","targetId","start","end","reason");
                if(current.agentId!=null) throw conflict("已有代理安排，请先结束原代理");
                if(!current.active) throw conflict("原岗位人员未在岗，需先正式交接");
                target=f.id("targetId");
                if(target==owner) throw invalid("不能代理本人岗位");
                var agent=available(hall,target);
                var start=Schedule.day(f.text("start",10));
                var end=Schedule.day(f.text("end",10));
                period(today,start,end);
                db.update("""
                    INSERT INTO campus_food_proxy(school_id,hall_id,owner_id,agent_id,start_day,end_day,authorization_version,handed_over)
                    VALUES(1,?,?,?,?,?,?,?)
                    """,hall,owner,target,start,end,v,start.equals(today));
                summary=agent.name()+"代理"+current.person+"的"+LABELS.get(current.duty)+"职责（"+start+" 至 "+end+"）";
                if(start.equals(today)) notify=target;
            }
            case "restore" -> {
                f.only("version","action","hallId","userId","reason");
                if(current.agentId==null) throw conflict("暂无可结束的代理");
                target=current.agentId;
                db.update("DELETE FROM campus_food_proxy WHERE school_id=1 AND hall_id=? AND owner_id=?",hall,owner);
                summary="取消"+current.agent+"的代理，"+current.person+"负责"+LABELS.get(current.duty);
                if(current.delegated) notify=owner;
            }
            case "revoke","replace" -> {
                if(current.agentId!=null) throw conflict("请先结束该岗位的代理安排");
                if(action.equals("replace")) {
                    f.only("version","action","hallId","userId","targetId","reason");
                    target=f.id("targetId");
                    var to=available(hall,target);
                    db.update("UPDATE campus_food_duty SET user_id=? WHERE school_id=1 AND hall_id=? AND user_id=?",target,hall,owner);
                    if(current.duty.equals("fix")) {
                        db.update("""
                            UPDATE campus_food_case SET worker_id=? WHERE school_id=1 AND hall_id=?
                            AND worker_id=? AND state IN ('rectify','verify')
                            """,target,hall,owner);
                    }
                    summary=current.person+"将"+LABELS.get(current.duty)+"交接给"+to.name();
                    notify=target;
                } else {
                    f.only("version","action","hallId","userId","reason");
                    if(current.duty.equals("fix") && store.count("""
                        SELECT COUNT(*) FROM campus_food_case WHERE school_id=1 AND hall_id=? AND worker_id=?
                        AND state IN ('rectify','verify')
                        """,hall,owner)>0) throw conflict("有未办结整改，请使用岗位交接");
                    db.update("DELETE FROM campus_food_duty WHERE school_id=1 AND hall_id=? AND user_id=?",hall,owner);
                    summary="撤销"+current.person+"的"+LABELS.get(current.duty)+"职责";
                }
            }
            default -> throw invalid("未知食安岗位操作");
        }
        food.ensureCovered(hall);
        db.update("""
            INSERT INTO campus_food_authorization(school_id,version_no,hall_id,actor_id,owner_id,target_id,action_code,summary,reason)
            VALUES(1,?,?,?,?,?,?,?,?)
            """,v,hall,actor.id(),owner,target,action,summary,reason);
        store.audit(actor.id(),"food_role_"+action,owner);
        if(notify>0) food.handoff(hall,notify,"duty-"+v);
        return roles(actor);
    }

    // Reads always follow the effective dates. This sweep only relays open tasks after a date change or restart.
    @Scheduled(initialDelay=8000,fixedDelay=60000)
    @Transactional
    public void relay() {
        var today=AnnouncementRules.today();
        record Switch(long hall,long owner,long agent,long version,boolean expired,boolean started) {}
        var changes=db.query("""
            SELECT hall_id,owner_id,agent_id,authorization_version,end_day<?,handed_over FROM campus_food_proxy
            WHERE school_id=1 AND NOT returned AND start_day<=? AND (NOT handed_over OR end_day<?)
            FOR UPDATE
            """,(r,n)->new Switch(r.getLong(1),r.getLong(2),r.getLong(3),r.getLong(4),r.getBoolean(5),r.getBoolean(6)),
            today,today,today);
        for(var c:changes) {
            if(!c.expired || c.started) food.handoff(c.hall,c.expired?c.owner:c.agent,(c.expired?"end-":"start-")+c.version);
            db.update("UPDATE campus_food_proxy SET handed_over=1,returned=? WHERE school_id=1 AND hall_id=? AND owner_id=?",
                c.expired,c.hall,c.owner);
        }
    }
}
