package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.LeaveHours.*;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class LeavePolicy {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final ObjectMapper mapper;
    LeavePolicy(OfficeStore store,ObjectMapper mapper) { this.store=store; this.db=store.db; this.mapper=mapper; }

    record Day(String date,boolean working,String name) {}
    record Policy(int year,int version,List<Rule> rules,List<Day> days) {}
    record Key(long user,String kind) {}
    record Config(Map<String,Rule> rules,Map<Key,Integer> quotas,List<Day> days) {
        Integer limit(Key k) { return quotas.getOrDefault(k,rules.get(k.kind()).limitMinutes()); }
    }
    static boolean manager(Account actor) { return actor.has("administrator") || actor.has("super_admin"); }
    static int year(long value) {
        if(value<2000 || value>2099) throw invalid("请选择 2000 至 2099 年");
        return (int)value;
    }
    int version() {
        return db.queryForObject("SELECT COALESCE(MAX(version_no),1) FROM campus_leave_policy WHERE school_id=1",Integer.class);
    }
    Config config(int year,Long owner) {
        var rules=new LinkedHashMap<String,Rule>();
        for(String kind:LeaveHours.KINDS) rules.put(kind,new Rule(kind,null,null,null,null));
        db.query("""
            SELECT kind,limit_minutes,proof_minutes,leader_minutes,principal_minutes
            FROM campus_leave_rule WHERE school_id=1 AND school_year=?
            """,r->{ String kind=r.getString(1);
                rules.put(kind,new Rule(kind,r.getObject(2,Integer.class),r.getObject(3,Integer.class),
                    r.getObject(4,Integer.class),r.getObject(5,Integer.class)));
            },year);
        var quotas=new HashMap<Key,Integer>();
        db.query("""
            SELECT user_id,kind,limit_minutes FROM campus_leave_quota WHERE school_id=1 AND school_year=? AND (? IS NULL OR user_id=?)
            """,r->{ quotas.put(new Key(r.getLong(1),r.getString(2)),r.getInt(3)); },year,owner,owner);
        var days=db.query("""
            SELECT work_date,working,day_name FROM campus_leave_day WHERE school_id=1 AND work_date BETWEEN ? AND ? ORDER BY work_date
            """,(r,n)->new Day(r.getString(1),r.getBoolean(2),r.getString(3)),LocalDate.of(year,1,1),LocalDate.of(year,12,31));
        return new Config(rules,quotas,days);
    }
    Policy policy(Account actor,int year) {
        if(!manager(actor)) throw forbidden();
        var c=config(year(year),0L);
        return new Policy(year,version(),List.copyOf(c.rules.values()),c.days);
    }
    private LocalDate date(String value,int year) {
        try {
            var date=LocalDate.parse(value);
            if(date.getYear()==year) return date;
        } catch(DateTimeException ignored) {}
        throw invalid("校历日期必须在选定的年度内");
    }
    private Integer minutes(Fields f,String key,int min) {
        Object value=f.data().get(key);
        if(value==null && f.data().containsKey(key)) return null;
        if(value instanceof Integer n && n>=min && n<=366*480) return n;
        throw invalid("请填写 "+min+" 至 175680 的整分钟数，或留空");
    }
    @SuppressWarnings("unchecked")
    private static Fields nested(Fields f,String key,String... names) {
        if(!(f.data().get(key) instanceof Map<?,?> values)) throw invalid("请核对配置项");
        return new Fields((Map<String,Object>)values).only(names);
    }
    // store.writing(...,true) serializes changes with leave submissions and personnel moves.
    Policy update(Account actor,Map<String,Object> input) {
        if(!manager(actor)) throw forbidden();
        var f=new Fields(input).only("year","version","day","removeDate","rule","quota");
        int y=year(f.id("year"));
        int v=version();
        if(f.id("version")!=v) throw conflict("校历或额度已更新，请刷新后重新核对");
        if(input.size()!=3) throw invalid("每次只可修改一项请假配置");
        if(input.containsKey("rule")) {
            var r=nested(f,"rule","kind","limitMinutes","proofMinutes","leaderMinutes","principalMinutes");
            Integer leader=minutes(r,"leaderMinutes",1),principal=minutes(r,"principalMinutes",1);
            if(principal!=null && (leader==null || principal<leader)) throw invalid("校领导审批门槛须不低于分管领导");
            db.update("""
                INSERT INTO campus_leave_rule(school_id,school_year,kind,limit_minutes,proof_minutes,leader_minutes,principal_minutes)
                VALUES(1,?,?,?,?,?,?) AS incoming ON DUPLICATE KEY UPDATE limit_minutes=incoming.limit_minutes,
                proof_minutes=incoming.proof_minutes,leader_minutes=incoming.leader_minutes,principal_minutes=incoming.principal_minutes
                """,y,LeaveHours.kind(r),minutes(r,"limitMinutes",0),minutes(r,"proofMinutes",1),leader,principal);
        } else if(input.containsKey("quota")) {
            var q=nested(f,"quota","kind","userId","limitMinutes");
            long user=q.id("userId");
            String kind=LeaveHours.kind(q);
            var limit=minutes(q,"limitMinutes",0);
            if(!store.user(user).has("teacher")) throw invalid("请选择教师账号");
            if(limit==null) db.update("DELETE FROM campus_leave_quota WHERE school_id=1 AND school_year=? AND user_id=? AND kind=?",y,user,kind);
            else db.update("""
                INSERT INTO campus_leave_quota(school_id,school_year,user_id,kind,limit_minutes)
                VALUES(1,?,?,?,?) AS incoming ON DUPLICATE KEY UPDATE limit_minutes=incoming.limit_minutes
                """,y,user,kind,limit);
        } else if(input.containsKey("day")) {
            var d=nested(f,"day","date","working","name");
            db.update("""
                INSERT INTO campus_leave_day(school_id,work_date,working,day_name)
                VALUES(1,?,?,?) AS incoming ON DUPLICATE KEY UPDATE working=incoming.working,day_name=incoming.day_name
                """,date(d.text("date",10),y),d.flag("working"),d.text("name",60));
        } else {
            db.update("DELETE FROM campus_leave_day WHERE school_id=1 AND work_date=?",date(f.text("removeDate",10),y));
        }
        db.update("INSERT INTO campus_leave_policy(school_id,version_no,actor_id,change_json) VALUES(1,?,?,?)",
            v+1,actor.id(),mapper.writeValueAsString(input));
        store.audit(actor.id(),"leave_policy",v+1);
        return policy(actor,y);
    }
}
