package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

final class AnnouncementRules {
    static final ZoneId ZONE=ZoneId.of("Asia/Shanghai");
    static LocalDate today() { return LocalDate.now(ZONE); }

    static boolean eligible(Account a) {
        return eligible(a.enabled(),a.roles());
    }
    static boolean eligible(boolean enabled,List<String> roles) {
        return enabled && Collections.disjoint(roles,List.of("repairer","vendor","super_admin","administrator"))
            && (roles.contains("teacher") || !Collections.disjoint(roles,OfficeStore.STEPS));
    }
    static void manager(Account a) {
        if(!canManage(a)) throw forbidden();
    }
    static boolean canManage(Account a) {
        return a.enabled() && (a.has("administrator") || a.has("super_admin"));
    }
    static String requestId(Fields f) {
        String id=f.text("requestId",64);
        if(!id.matches("[A-Za-z0-9_-]{12,64}")) throw invalid("请核对请求号");
        return id;
    }
    static List<Long> ids(Fields f,String name,boolean optionalSelection) {
        Object value=f.data().get(name);
        if(!(value instanceof List<?> list) || list.size()>10000 || !optionalSelection && list.isEmpty())
            throw invalid("请核对接收范围和人数");
        var result=new TreeSet<Long>();
        for(Object id:list) if(!result.add(Fields.positive(id))) throw invalid("同一列表中请勿重复选择");
        return List.copyOf(result);
    }
    record Unit(long id,String name) {}
    record Person(long id,String name,long unitId,String unitName) {}
    record Audience(List<Unit> units,List<Person> users,String today) {}
    record Publish(String requestId,String title,String body,String due,
                   List<Long> unitIds,List<Long> userIds,List<Long> recipientIds) {
        static Publish parse(Map<String,Object> body) {
            var f=new Fields(body).only("requestId","title","body","due","unitIds","userIds","recipientIds");
            var due=f.text("due",10);
            Schedule.day(due);
            var selection=Selection.parse(f);
            return new Publish(AnnouncementRules.requestId(f),f.text("title",100),f.text("body",5000),
                due,selection.unitIds,selection.userIds,selection.recipientIds);
        }
        List<Person> resolve(Audience current) {
            if(due.compareTo(current.today)<0) throw invalid("回执截止日期不能早于今天");
            return new Selection(unitIds,userIds,recipientIds).resolve(current);
        }
    }
    record Selection(List<Long> unitIds,List<Long> userIds,List<Long> recipientIds) {
        static Selection parse(Fields f) {
            var units=ids(f,"unitIds",true);
            var users=ids(f,"userIds",true);
            if(units.isEmpty() && users.isEmpty()) throw invalid("请至少选择一个部门或一名人员");
            return new Selection(units,users,ids(f,"recipientIds",false));
        }
        List<Person> resolve(Audience current) {
            var departments=Set.copyOf(unitIds);
            var requested=Set.copyOf(userIds);
            var matched=new TreeMap<Long,Person>();
            for(var person:current.users)
                if(departments.contains(person.unitId) || requested.contains(person.id)) matched.put(person.id,person);
            var units=new HashSet<Long>();
            for(var u:current.units) units.add(u.id);
            if(!units.containsAll(departments) || !matched.keySet().containsAll(requested)
                || !List.copyOf(matched.keySet()).equals(recipientIds))
                throw conflict("人员范围已变化，请刷新名册并重新核对人数");
            return List.copyOf(matched.values());
        }
    }
    record Reminder(String requestId,List<Long> userIds) {
        static Reminder parse(Map<String,Object> body) {
            var f=new Fields(body).only("requestId","userIds");
            return new Reminder(AnnouncementRules.requestId(f),ids(f,"userIds",false));
        }
    }
}
