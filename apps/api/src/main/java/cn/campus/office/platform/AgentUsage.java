package cn.campus.office.platform;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class AgentUsage {
    private final JdbcTemplate db;
    AgentUsage(OfficeStore store) { db=store.db; }

    // Reporting deliberately excludes filenames, submitted text, recognition results and attachment handles.
    record Call(long id,String agent,String name,long userId,String person,long unitId,String unit,String state,
                long charged,long refunded,String createdAt,String finishedAt) {}
    static final String COLUMNS="r.id,r.agent_code,r.user_id,r.person,r.unit_id,r.unit_name,r.state,r.charged,r.created_at,r.finished_at";
    static Call call(ResultSet r,int n) throws SQLException {
        var finished=r.getTimestamp("finished_at");
        var code=r.getString("agent_code");
        var state=r.getString("state");
        long price=r.getLong("charged");
        return new Call(r.getLong("id"),code,AgentCredits.find(code).name(),r.getLong("user_id"),r.getString("person"),
            r.getLong("unit_id"),r.getString("unit_name"),state,price,"refunded".equals(state)?price:0,
            r.getTimestamp("created_at").toInstant().toString(),finished==null?"":finished.toInstant().toString());
    }
    record Group(String key,String label,long calls,long success,long running,long charged,long refunded,long net) {}
    record Totals(long calls,long success,long running,long charged,long refunded,long net) {
        Totals add(Group g) { return new Totals(calls+g.calls,success+g.success,running+g.running,charged+g.charged,
            refunded+g.refunded,net+g.net); }
    }
    record UsageDay(String date,long calls,long net) {}
    record Report(String from,String to,String group,Totals totals,List<Group> groups,int page,long total,List<Call> rows,List<UsageDay> daily) {}
    static String column(String group) {
        return switch(group) {
            case "unit" -> "r.unit_id";
            case "user" -> "r.user_id";
            case "agent" -> "r.agent_code";
            default -> throw invalid("请选择部门、教师或智能体");
        };
    }
    static LocalDate date(String value,LocalDate fallback) {
        return value==null?fallback:Schedule.day(value);
    }
    Report report(Account actor,String from,String to,String group,String key,int page,boolean mine) {
        LocalDate today=AnnouncementRules.today();
        var start=date(from,today.withDayOfMonth(1));
        var end=date(to,today);
        if(start.isAfter(end) || end.isAfter(today) || end.isAfter(start.plusDays(365)) || page<1 || page>1000000)
            throw invalid("请核对日期和页码，最多查询 366 天");
        String col=column(group);
        String label=switch(group) { case "user" -> "MAX(r.person)"; case "unit" -> "MAX(r.unit_name)"; default -> col; };
        String scope=" FROM campus_agent_run r WHERE r.school_id=1 AND r.created_at>=? AND r.created_at<?";
        List<Object> params=new ArrayList<>();
        for(var day:List.of(start,end.plusDays(1))) params.add(java.sql.Timestamp.from(day.atStartOfDay(AnnouncementRules.ZONE).toInstant()));
        boolean personal=mine || !AgentCredits.reports(actor);
        if(personal) {
            scope+=" AND r.user_id=?";
            params.add(actor.id());
        }
        var list=db.query("SELECT "+col+","+label+"""
            ,COUNT(*) calls,SUM(r.state='success') successes,SUM(r.state='running') running,
            SUM(r.charged) charged,SUM(IF(r.state='refunded',r.charged,0)) refunded,
            SUM(IF(r.state='refunded',0,r.charged)) net
            """+scope+" GROUP BY "+col+" ORDER BY net DESC,calls DESC,"+col,(r,n)->{
                String id=r.getString(1);
                String name=group.equals("agent")?AgentCredits.find(id).name():r.getString(2);
                return new Group(id,name,r.getLong(3),r.getLong(4),r.getLong(5),r.getLong(6),r.getLong(7),r.getLong(8));
            },params.toArray());
        // As in the demonstration, show idle departments and agents in a school-wide report.
        // A personal report must never expose the organization directory.
        if(!personal) {
            Set<String> present=new HashSet<>();
            for(var g:list) present.add(g.key);
            if(group.equals("unit")) {
                db.query("SELECT id,name FROM campus_org_unit WHERE school_id=1 ORDER BY id",r->{
                    String id=r.getString(1);
                    if(!present.contains(id)) list.add(new Group(id,r.getString(2),0,0,0,0,0,0));
                });
            }
            if(group.equals("agent")) for(var a:AgentCredits.CATALOG)
                if(!present.contains(a.code())) list.add(new Group(a.code(),a.name(),0,0,0,0,0,0));
            if(group.equals("user")) list.replaceAll(g->new Group(g.key,g.label+" · #"+g.key,g.calls,g.success,
                g.running,g.charged,g.refunded,g.net));
        }
        var totals=new Totals(0,0,0,0,0,0);
        for(var row:list) totals=totals.add(row);
        long count=totals.calls;
        if(!key.isEmpty()) {
            if(group.equals("agent")) AgentCredits.find(key);
            else if(!key.matches("[1-9][0-9]{0,17}")) throw invalid("无效的分组编号");
            scope+=" AND "+col+"=?";
            params.add(key);
            count=list.stream().filter(g->g.key.equals(key)).mapToLong(Group::calls).sum();
        }
        var daily=db.query("""
            SELECT DATE(r.created_at + INTERVAL 8 HOUR),COUNT(*),SUM(IF(r.state='refunded',0,r.charged))
            """+scope+" GROUP BY 1 ORDER BY 1",
            (r,n)->new UsageDay(r.getString(1),r.getLong(2),r.getLong(3)),params.toArray());
        params.add((page-1)*20);
        var rows=db.query("SELECT "+COLUMNS+scope+" ORDER BY r.created_at DESC,r.id DESC LIMIT 20 OFFSET ?",
            AgentUsage::call,params.toArray());
        return new Report(start.toString(),end.toString(),group,totals,list,page,count,rows,daily);
    }
}
