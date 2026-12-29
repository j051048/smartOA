package cn.campus.office.platform;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import java.sql.*;
import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.LeaveFlow.*;
import static cn.campus.office.platform.LeaveFlow.text;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class LeaveService {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final ObjectMapper mapper;
    private final WxEvents wx;
    private final ApprovalRouting routing;
    LeaveService(OfficeStore store,ObjectMapper mapper,WxEvents wx,ApprovalRouting routing) {
        this.wx=wx; this.routing=routing;
        this.store=store; this.db=store.db; this.mapper=mapper;
    }

    record Row(long id,String no,int version,int revision,String kind,String start,String end,
        String applicant,String unitName,String approver,String state,String actualEnd,long minutes,
        boolean mine,boolean todo,List<String> actions,String createdAt,String updatedAt) {}
    record Event(int version,int revision,String action,String actor,String note,String kind,
                 String start,String end,String actualEnd,String createdAt) {}
    record Detail(@JsonUnwrapped Row row,String reason,List<Event> events,String now) {}
    record Conflict(long id,String no,String kind,String start,String end) {}
    record Appointment(long id,String title,String date,String start,String end) {}
    record Check(long minutes,String now,List<Conflict> conflicts,List<Appointment> schedules) {}

    record Request(long id,String no,int version,int revision,long owner,long unit,long reviewer,
        String applicant,String unitName,String approver,String kind,LeaveFlow flow,String created,String updated,
        long delegation) {
        boolean mine(Account a) { return a.id()==owner && a.has("teacher"); }
        boolean allowed(Account a) {
            return mine(a) || (a.id()==reviewer && a.id()!=owner && a.eligible(1,unit));
        }
        Row row(Account a,LocalDateTime now) {
            if(!allowed(a)) throw forbidden();
            return row(mine(a),now);
        }
        private Row row(boolean mine,LocalDateTime now) {
            var period=flow.period();
            return new Row(id,no,version,revision,kind,text(period.start()),text(period.end()),
                applicant,unitName,approver,flow.state(),text(flow.actual()),period.minutes(),
                mine,flow.todo(mine,now),flow.actions(mine,now),created,updated);
        }
    }
    private static final String SUMMARY="""
        SELECT l.id,l.leave_no,l.version_no,l.revision_no,l.owner_id,l.unit_id,l.applicant,l.unit_name,
               COALESCE(d.agent_id,l.approver_id) AS approver_id,d.id AS delegation_id,
               CASE WHEN e.action_code IN ('approve','return','confirm','sendBack') THEN e.actor_name
                    ELSE COALESCE(agent.display_name,l.approver) END AS approver,
               l.kind,l.start_at,l.end_at,l.actual_end,l.state,l.created_at,l.updated_at,e.action_code AS last_action
        FROM campus_leave l
        LEFT JOIN campus_leave_event e ON e.school_id=l.school_id AND e.leave_id=l.id AND e.version_no=l.version_no
        LEFT JOIN campus_flow_active d ON d.school_id=l.school_id AND d.unit_id=l.unit_id AND d.stage=1
            AND d.user_id=l.approver_id AND d.agent_id<>l.owner_id AND l.state IN ('pending','closing')
        LEFT JOIN campus_user agent ON agent.school_id=l.school_id AND agent.id=d.agent_id
        WHERE l.school_id=1
        """;
    private static LeaveFlow flow(ResultSet r,boolean correction) throws SQLException {
        return new LeaveFlow(r.getString("state"),new Interval(r.getObject("start_at",LocalDateTime.class),
            r.getObject("end_at",LocalDateTime.class)),r.getObject("actual_end",LocalDateTime.class),correction);
    }
    private static Request read(ResultSet r,int index) throws SQLException {
        return new Request(r.getLong("id"),r.getString("leave_no"),r.getInt("version_no"),r.getInt("revision_no"),
            r.getLong("owner_id"),r.getLong("unit_id"),r.getLong("approver_id"),r.getString("applicant"),
            r.getString("unit_name"),r.getString("approver"),r.getString("kind"),flow(r,"sendBack".equals(r.getString("last_action"))),
            r.getTimestamp("created_at").toInstant().toString(),r.getTimestamp("updated_at").toInstant().toString(),
            r.getLong("delegation_id"));
    }
    static Optional<Request> find(JdbcTemplate db,long id,boolean lock) {
        return db.query(SUMMARY+" AND l.id=?"+(lock?" FOR UPDATE":""),LeaveService::read,id)
            .stream().findFirst();
    }
    private Request get(Account actor,long id,boolean lock) {
        return find(db,id,lock).filter(item->item.allowed(actor)).orElseThrow(OfficeError::forbidden);
    }
    List<Row> list(Account actor,boolean desk) {
        if(!actor.has("teacher") && !actor.has("department_head")) {
            if(desk) return List.of();
            throw forbidden();
        }
        var now=LeaveFlow.now();
        return db.query(SUMMARY+"""
            AND (l.owner_id=? OR (COALESCE(d.agent_id,l.approver_id)=? AND l.unit_id=?
                AND (?=0 OR l.state IN ('pending','closing'))))
            ORDER BY l.updated_at DESC,l.id DESC
            """,LeaveService::read,actor.has("teacher")?actor.id():0,
                actor.has("department_head")?actor.id():0,actor.unitId(),desk)
            .stream().map(item->item.row(actor,now)).toList();
    }
    Detail detail(Account actor,long id) {
        var item=get(actor,id,false);
        return detail(item,item.mine(actor));
    }
    private Detail detail(Request item,boolean mine) {
        long id=item.id();
        var events=db.query("""
            SELECT * FROM campus_leave_event WHERE school_id=1 AND leave_id=? ORDER BY version_no
            """,(r,n)->new Event(r.getInt("version_no"),r.getInt("revision_no"),r.getString("action_code"),
                r.getString("actor_name"),r.getString("note"),r.getString("kind"),text(r.getObject("start_at",LocalDateTime.class)),
                text(r.getObject("end_at",LocalDateTime.class)),text(r.getObject("actual_end",LocalDateTime.class)),
                r.getTimestamp("created_at").toInstant().toString()),id);
        var now=LeaveFlow.now();
        String reason=db.queryForObject("SELECT reason FROM campus_leave WHERE school_id=1 AND id=?",String.class,id);
        return new Detail(item.row(mine,now),reason,events,text(now));
    }
    List<Schedule> calendar(Account actor,Schedule.Range range) {
        if(!actor.has("teacher")) return List.of();
        List<Schedule> items=new ArrayList<>();
        db.query("""
            SELECT id,version_no,kind,state,start_at,end_at,actual_end,updated_at FROM campus_leave
            WHERE school_id=1 AND owner_id=? AND state IN ('approved','closing','closed')
              AND start_at<? AND end_at>?
            """,r->{
            items.addAll(flow(r,false).calendar(r.getLong("id"),r.getInt("version_no"),r.getString("kind"),
                r.getTimestamp("updated_at").toInstant().toString(),range));
        },actor.id(),range.to().plusDays(1).atStartOfDay(),range.from().atStartOfDay());
        return items;
    }

    Check check(Account actor,Map<String,Object> body) {
        if(!actor.has("teacher")) throw forbidden();
        var f=new Fields(body).only("start","end","id");
        long skip=body.containsKey("id")?f.id("id"):0;
        if(skip!=0) {
            var item=get(actor,skip,false);
            if(!item.mine(actor)) throw forbidden();
            if(!item.flow.state().equals("returned")) throw conflict("只可在重新提交时排除原退回申请");
        }
        return inspect(actor.id(),Interval.parse(f),skip);
    }
    private List<Conflict> overlaps(long owner,Interval period,long skip) {
        return db.query("""
            SELECT id,leave_no,kind,state,start_at,end_at,actual_end FROM campus_leave
            WHERE school_id=1 AND owner_id=? AND id<>? AND state IN ('pending','approved','closing','closed')
              AND start_at<? AND end_at>? ORDER BY start_at,id
            """,(r,n)->{
                var prior=flow(r,false);
                var end=prior.effectiveEnd();
                return period.intersects(prior.period().start(),end)
                    ?new Conflict(r.getLong("id"),r.getString("leave_no"),r.getString("kind"),
                        text(prior.period().start()),text(end)):null;
            },owner,skip,period.end(),period.start()).stream().filter(Objects::nonNull).toList();
    }
    private Check inspect(long owner,Interval period,long skip) {
        var conflicts=overlaps(owner,period,skip);
        var appointments=db.query("""
            SELECT id,title,event_date,start_time,end_time FROM campus_schedule
            WHERE school_id=1 AND owner_id=? AND state='open' AND event_date BETWEEN ? AND ?
              AND TIMESTAMP(event_date,start_time)<? AND TIMESTAMP(event_date,end_time)>?
            ORDER BY event_date,start_time,id
            """,(r,n)->new Appointment(r.getLong(1),r.getString(2),r.getObject(3,LocalDate.class).toString(),
                r.getObject(4,LocalTime.class).toString(),r.getObject(5,LocalTime.class).toString()),
            owner,period.start().toLocalDate(),period.end().toLocalDate(),period.end(),period.start());
        return new Check(period.minutes(),text(LeaveFlow.now()),conflicts,appointments);
    }
    private Account validate(Account owner,Form form,long skip) {
        var result=inspect(owner.id(),form.period(),skip);
        if(!result.conflicts.isEmpty()) throw conflict("与已有请假时段重叠，请重新检查时间");
        if(!form.acknowledge() && !result.schedules.isEmpty()) throw conflict("与个人日程重叠，请重新核对并确认");
        return routing.head(owner);
    }
    private void lock(long owner) {
        db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,owner);
    }
    private Detail event(long id,Account a,String action,String note,LocalDateTime actual) {
        db.update("""
            INSERT INTO campus_leave_event(school_id,leave_id,version_no,revision_no,action_code,actor_id,actor_name,
                note,kind,start_at,end_at,actual_end)
            SELECT school_id,id,version_no,revision_no,?,?,?,?,kind,start_at,end_at,? FROM campus_leave
            WHERE school_id=1 AND id=?
            """,action,a.id(),a.name(),note,actual,id);
        store.audit(a.id(),"leave_"+action,id);
        // A delegate's authority ends with this action. Return the receipt using the role
        // checked under lock, without granting the delegate access to subsequent reads.
        var item=find(db,id,false).orElseThrow();
        wx.leave(item,a,action);
        return detail(item,item.mine(a));
    }

    Detail create(Account actor,Map<String,Object> body) {
        if(!actor.has("teacher")) throw forbidden();
        var f=new Fields(body).only("requestId","kind","start","end","reason","acknowledge");
        String key=f.text("requestId",64);
        if(!key.matches("[a-zA-Z0-9_-]{12,64}")) throw invalid("请核对请假请求号");
        var form=Form.parse(f);
        var period=form.period();
        var hash=OfficeStore.digest(mapper.writeValueAsBytes(form));
        lock(actor.id());
        var prior=db.query("SELECT id,request_hash FROM campus_leave WHERE school_id=1 AND owner_id=? AND request_id=?",
            (r,n)->{
                if(!Arrays.equals(hash,r.getBytes(2))) throw conflict("同一请求号不能用于不同请假内容");
                return r.getLong(1);
            },actor.id(),key);
        if(!prior.isEmpty()) return detail(actor,prior.getFirst());
        var head=validate(actor,form,0);
        String no="QJ-"+UUID.randomUUID().toString().replace("-","").substring(0,12).toUpperCase(Locale.ROOT);
        db.update("""
            INSERT INTO campus_leave(school_id,leave_no,owner_id,request_id,request_hash,applicant,unit_id,unit_name,
                approver_id,approver,kind,start_at,end_at,reason) VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,no,actor.id(),key,hash,actor.name(),actor.unitId(),actor.unitName(),head.id(),head.name(),
            form.kind(),period.start(),period.end(),form.reason());
        long id=store.insertedId();
        return event(id,actor,"create",form.reason(),null);
    }
    Detail act(Account actor,long id,Map<String,Object> body) {
        var f=new Fields(body);
        String action=f.text("action",16);
        switch(action) {
            case "resubmit" -> f.only("version","action","kind","start","end","reason","acknowledge");
            case "report" -> f.only("version","action","actualEnd","note");
            default -> f.only("version","action","note");
        }
        // Lock in the same order as personal calendar writes, then reread the latest version.
        long owner=get(actor,id,false).owner;
        lock(owner);
        var item=get(actor,id,true);
        if(f.id("version")!=item.version) throw conflict("请假记录已更新，请刷新后处理");
        var now=LeaveFlow.now();
        boolean mine=item.mine(actor);
        if(!item.flow.actions(mine,now).contains(action)) throw forbidden();
        Form form=action.equals("resubmit")?Form.parse(f):null;
        var back=action.equals("report")?LeaveFlow.time(f.text("actualEnd",16)):null;
        String note=form==null?f.text("note",500,Set.of("return","sendBack").contains(action)):form.reason();
        LeaveFlow next=item.flow.apply(mine,action,now,form==null?null:form.period(),back);
        if(form!=null) {
            var head=validate(actor,form,id);
            db.update("""
                UPDATE campus_leave SET version_no=version_no+1,revision_no=revision_no+1,state='pending',
                    kind=?,start_at=?,end_at=?,reason=?,applicant=?,unit_id=?,unit_name=?,approver_id=?,approver=?
                WHERE school_id=1 AND id=?
                """,form.kind(),form.period().start(),form.period().end(),form.reason(),actor.name(),actor.unitId(),
                actor.unitName(),head.id(),head.name(),id);
        } else {
            if("approve".equals(action) && !overlaps(owner,next.period(),id).isEmpty())
                throw conflict("与已有请假时段重叠，请退回申请人核对");
            db.update("""
                UPDATE campus_leave SET version_no=version_no+1,state=?,actual_end=? WHERE school_id=1 AND id=?
                """,next.state(),next.actual(),id);
        }
        if(!mine && item.delegation>0) {
            String step=item.flow.state().equals("closing")?"销假":"请假";
            String result=Set.of("approve","confirm").contains(action)?"通过":"退回";
            ApprovalRouting.record(store,actor,"代理审批",item.no+" · "+step+result,
                "临时代理 #"+item.delegation,"leave",id);
        }
        return event(id,actor,action,note,"sendBack".equals(action)?item.flow.actual():next.actual());
    }
}
