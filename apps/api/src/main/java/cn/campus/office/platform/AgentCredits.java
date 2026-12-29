package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class AgentCredits {
    private final OfficeStore store;
    private final JdbcTemplate db;
    AgentCredits(OfficeStore store) { this.store=store; db=store.db; }

    record Agent(String code,String name,String description,int price) {}
    static final List<Agent> CATALOG=List.of(
        new Agent("guide","报账材料助手","描述事项和金额，按当前制度列出材料与审批步骤。",1),
        new Agent("invoice","发票扫描","提取发票号码、日期和价税合计，核对交易双方。",1),
        new Agent("receipt","签收单核算","核对签收金额、数量和单价，列出需复核的明细。",2),
        new Agent("contract","合同风险初筛","识别签约主体、金额和风险条款，标出原文页码。",3));
    static Agent find(String code) {
        return CATALOG.stream().filter(a->a.code.equals(code)).findFirst().orElseThrow(()->invalid("未找到该智能体"));
    }
    static boolean member(Account u) {
        return u.enabled() && !u.roles().isEmpty() && !u.has("super_admin") && !u.repairWorker();
    }
    static boolean allowed(Account u,String code) {
        return member(u) && (code.equals("guide") || u.has("teacher") && !u.has("administrator"));
    }
    static boolean reports(Account u) { return u.has("super_admin") || u.has("school_leader"); }
    record Wallet(String month,long quota,long bonus,long charged,long refunded,long balance) {}
    record Usage(long bonus,long charged,long refunded) {
        Wallet wallet(LocalDate month,long quota) {
            return new Wallet(YearMonth.from(month).toString(),quota,bonus,charged,refunded,
                Math.max(0,quota+bonus+refunded-charged));
        }
    }
    static final Usage EMPTY=new Usage(0,0,0);
    record Info(String code,String name,String description,long price,boolean enabled,boolean allowed) {}
    record Center(String today,Wallet wallet,List<Info> agents,boolean canManage,boolean canReport) {}
    record Quota(String scope,String key,String label,long points) {}
    record Member(long id,String name,String username,long unitId,String unit,List<String> roles,Wallet wallet) {}
    record Change(String actor,String summary,String reason,String createdAt) {}
    record Admin(String today,long version,long defaultQuota,List<Info> agents,List<Member> people,
                 List<Quota> quotas,List<Change> history) {}

    record Setting(String scope,String key,String label,long points,boolean enabled) {}
    static class Policy {
        final Map<String,Setting> values=new LinkedHashMap<>();
        Policy(List<Setting> settings) { for(var s:settings) values.put(s.scope+":"+s.key,s); }
        long defaultQuota() { return values.containsKey("school:all")?values.get("school:all").points:100; }
        long quota(Account u) {
            var user=values.get("user:"+u.id());
            if(user!=null) return user.points;
            var unit=values.get("unit:"+u.unitId());
            if(unit!=null) return unit.points;
            return u.roles().stream().map(r->values.get("role:"+r)).filter(Objects::nonNull)
                .mapToLong(Setting::points).max().orElse(defaultQuota());
        }
        Info info(Account u,Agent a) {
            var rate=values.get("agent:"+a.code);
            return new Info(a.code,a.name,a.description,rate==null?a.price:rate.points,
                rate==null || rate.enabled,allowed(u,a.code));
        }
        List<Info> catalog(Account u) { return CATALOG.stream().map(a->info(u,a)).toList(); }
    }
    Policy policy() {
        return new Policy(db.query("""
            SELECT scope_kind,scope_key,label,points,enabled FROM campus_agent_policy
            WHERE school_id=1 ORDER BY scope_kind,scope_key
            """,(r,n)->new Setting(r.getString(1),r.getString(2),r.getString(3),r.getLong(4),r.getBoolean(5))));
    }
    Wallet wallet(Account u,LocalDate month,Policy policy) {
        if(!member(u)) return null;
        return db.query("""
            SELECT bonus,charged,refunded FROM campus_agent_month WHERE school_id=1 AND user_id=? AND month_start=?
            """,(r,n)->new Usage(r.getLong(1),r.getLong(2),r.getLong(3)),u.id(),month)
            .stream().findFirst().orElse(EMPTY).wallet(month,policy.quota(u));
    }
    Wallet desk(Account u,LocalDate today) { return member(u)?wallet(u,today.withDayOfMonth(1),policy()):null; }
    Center center(Account u) {
        var today=AnnouncementRules.today();
        var current=policy();
        return new Center(today.toString(),wallet(u,today.withDayOfMonth(1),current),current.catalog(u),
            u.has("super_admin"),reports(u));
    }
    private void init(long user,LocalDate month) {
        db.update("""
            INSERT INTO campus_agent_month(school_id,user_id,month_start) VALUES(1,?,?)
            ON DUPLICATE KEY UPDATE user_id=campus_agent_month.user_id
            """,user,month);
    }
    // MySQL port of Command's tenant_credit_atomic_guard. Admission and receipt share the caller's transaction.
    void charge(long user,LocalDate month,long quota,long price) {
        init(user,month);
        if(db.update("""
            UPDATE campus_agent_month SET charged=charged+?
            WHERE school_id=1 AND user_id=? AND month_start=? AND charged+?<=?+bonus+refunded
            """,price,user,month,price,quota)!=1) throw conflict("可用积分不足，请联系管理员或改用人工办理");
    }
    void refund(long user,LocalDate month,long price) {
        if(db.update("""
            UPDATE campus_agent_month SET refunded=refunded+?
            WHERE school_id=1 AND user_id=? AND month_start=? AND refunded+?<=charged
            """,price,user,month,price)!=1) throw conflict("请核对原月积分流水");
    }
    private long version() {
        return 1+store.count("SELECT COALESCE(MAX(version_no),0) FROM campus_agent_change WHERE school_id=1");
    }
    private List<Member> members(Policy current,LocalDate month) {
        var used=new HashMap<Long,Usage>();
        db.query("SELECT user_id,bonus,charged,refunded FROM campus_agent_month WHERE school_id=1 AND month_start=?",
            r->{ used.put(r.getLong(1),new Usage(r.getLong(2),r.getLong(3),r.getLong(4))); },month);
        return store.accounts(null).stream().filter(AgentCredits::member).map(a->new Member(a.id(),a.name(),a.username(),
            a.unitId(),a.unitName(),a.roles(),used.getOrDefault(a.id(),EMPTY).wallet(month,current.quota(a)))).toList();
    }
    Admin admin(Account u) {
        if(!u.has("super_admin")) throw forbidden();
        var today=AnnouncementRules.today();
        var current=policy();
        var changes=db.query("""
            SELECT u.display_name,c.summary,c.reason,c.created_at FROM campus_agent_change c
            JOIN campus_user u ON u.school_id=c.school_id AND u.id=c.actor_id
            WHERE c.school_id=1 ORDER BY c.version_no DESC LIMIT 100
            """,(r,n)->new Change(r.getString(1),r.getString(2),r.getString(3),r.getTimestamp(4).toInstant().toString()));
        return new Admin(today.toString(),version(),current.defaultQuota(),current.catalog(u),
            members(current,today.withDayOfMonth(1)),current.values.values().stream()
            .filter(s->Set.of("unit","user","role").contains(s.scope))
            .map(s->new Quota(s.scope,s.key,s.label,s.points)).toList(),changes);
    }
    static long points(Fields f,int min,int max) {
        Object amount=f.data().get("points");
        if(amount instanceof Integer || amount instanceof Long) {
            long n=((Number)amount).longValue();
            if(n>=min && n<=max) return n;
        }
        throw invalid("积分需为 "+min+" 至 "+max+" 的整数");
    }
    private static final Map<String,String> ROLES=Map.of("teacher","教师","department_head","部门负责人",
        "finance","财务","supervising_leader","分管领导","school_leader","校领导","administrator","行政人员");
    private String label(String scope,String key) {
        if(scope.equals("role") && ROLES.containsKey(key)) return ROLES.get(key);
        if(!key.matches("[1-9][0-9]{0,17}")) throw invalid("请选择有效人员或部门");
        long id=Long.parseLong(key);
        if(scope.equals("unit")) return db.queryForList("SELECT name FROM campus_org_unit WHERE school_id=1 AND id=?",
            String.class,id).stream().findFirst().orElseThrow(()->invalid("未找到部门"));
        if(scope.equals("user")) {
            var target=store.user(id);
            if(member(target)) return target.name()+"（"+target.username()+"）";
        }
        throw invalid("请选择在岗教职工");
    }
    // The school write lock also excludes concurrent calls and staff transfers until the policy is visible.
    Admin configure(Account u,Map<String,Object> data) {
        if(!u.has("super_admin")) throw forbidden();
        var f=new Fields(data);
        long version=f.id("version");
        if(version!=version()) throw conflict("积分配置已更新，请刷新后核对");
        String action=f.text("action",16),reason=f.text("reason",200);
        String scope,key,label,summary;
        boolean enabled=true;
        long amount;
        var current=policy();
        var month=AnnouncementRules.today().withDayOfMonth(1);
        switch(action) {
            case "bonus" -> {
                f.only("version","action","reason","userId","points");
                long user=f.id("userId");
                amount=points(f,1,1000000);
                scope="user"; key=Long.toString(user); label=label(scope,key);
                init(user,month);
                db.update("UPDATE campus_agent_month SET bonus=bonus+? WHERE school_id=1 AND user_id=? AND month_start=?",
                    amount,user,month);
                summary="为"+label+"补发 "+amount+" 积分，仅限 "+YearMonth.from(month)+" 使用";
            }
            case "price" -> {
                f.only("version","action","reason","agent","points","enabled");
                var agent=find(f.text("agent",20));
                scope="agent"; key=agent.code; label=agent.name;
                amount=points(f,1,10000); enabled=f.flag("enabled");
                var old=current.info(u,agent);
                summary=label+" · "+old.price()+" → "+amount+" 积分/次，"+(enabled?"启用":"停用");
            }
            case "default" -> {
                f.only("version","action","reason","points");
                scope="school"; key="all"; label="全校默认"; amount=points(f,0,1000000);
                summary=label+"月额度 "+current.defaultQuota()+" → "+amount;
            }
            case "quota","remove" -> {
                boolean remove=action.equals("remove");
                if(remove) f.only("version","action","reason","scope","key");
                else f.only("version","action","reason","scope","key","points");
                scope=f.text("scope",10); key=f.text("key",48);
                if(!Set.of("user","unit","role").contains(scope)) throw invalid("无效额度范围");
                var old=current.values.get(scope+":"+key);
                if(remove && old==null) throw conflict("额度规则已变化，请刷新");
                label=remove?old.label:label(scope,key);
                amount=remove?0:points(f,0,1000000);
                summary=label+"月额度 "+(old==null?"继承":old.points)+" → "+(remove?"继承":amount);
            }
            default -> throw invalid("请选择积分管理操作");
        }
        if(action.equals("remove")) {
            db.update("DELETE FROM campus_agent_policy WHERE school_id=1 AND scope_kind=? AND scope_key=?",scope,key);
        } else if(!action.equals("bonus")) {
            db.update("""
                INSERT INTO campus_agent_policy(school_id,scope_kind,scope_key,label,points,enabled) VALUES(1,?,?,?,?,?)
                ON DUPLICATE KEY UPDATE label=?,points=?,enabled=?
                """,scope,key,label,amount,enabled,label,amount,enabled);
        }
        if(Set.of("default","quota","remove").contains(action)) {
            var updated=policy();
            for(var person:members(updated,month)) {
                var w=person.wallet;
                if(w.quota+w.bonus+w.refunded<w.charged && w.quota<current.quota(store.user(person.id)))
                    throw conflict("新额度低于"+person.name+"本月已使用和待结算的积分");
            }
        }
        db.update("""
            INSERT INTO campus_agent_change(school_id,version_no,actor_id,action_code,scope_kind,scope_key,points,summary,reason)
            VALUES(1,?,?,?,?,?,?,?,?)
            """,version,u.id(),action,scope,key,amount,summary,reason);
        store.audit(u.id(),"agent_"+action,version);
        return admin(u);
    }
}
