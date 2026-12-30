package cn.campus.office.platform;

import java.sql.*;
import java.time.*;
import java.util.*;
import com.fasterxml.jackson.annotation.JsonUnwrapped;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.AnnouncementRules.*;
import static cn.campus.office.platform.MeetingWindow.*;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class MeetingService {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final AnnouncementService directory;
    private final ObjectMapper json;
    private final BookingService bookings;
    private final WxEvents wx;
    private final MeetingTasks tasks;
    MeetingService(MeetingTasks tasks,OfficeStore store,AnnouncementService directory,ObjectMapper json,BookingService bookings,WxEvents wx) {
        this.tasks=tasks; this.wx=wx;
        this.bookings=bookings;
        this.store=store; this.db=store.db; this.directory=directory; this.json=json;
    }
    record MeetingAudience(@JsonUnwrapped Audience audience,String now) {}
    record Base(long id,String no,String title,String place,String start,String end,String opens,String closes,
                String publisher,String unitName,String createdAt,String now,String phase) {}
    record MeetingRow(@JsonUnwrapped Base base,String status,String signedAt) {}
    record MeetingDetail(@JsonUnwrapped MeetingRow row,String note,@JsonUnwrapped MeetingTasks.Extra extra) {}
    record HostedRow(@JsonUnwrapped Base base,int total,int present,int late,int absent,int pending) {}
    record Attendee(long id,String name,String unitName,String status,String signedAt) {}
    record HostedDetail(@JsonUnwrapped HostedRow row,String note,List<Attendee> attendees,Long bookingId,@JsonUnwrapped MeetingTasks.Extra extra) {}
    record MeetingCode(String code,String now,String expiresAt) {
        @Override public String toString() { return "MeetingCode[expiresAt="+expiresAt+"]"; }
    }
    MeetingAudience audience(Account actor) {
        return new MeetingAudience(directory.audience(actor),stamp(now()));
    }

    private static final String COLUMNS="""
        SELECT m.id,m.meeting_no,m.publisher_name,m.publisher_unit,m.title,m.place,
               m.start_at,m.end_at,m.opens_at,m.closes_at,m.created_at
        """;
    private static final String JOIN="""
         FROM campus_meeting m JOIN campus_meeting_attendee a
           ON a.school_id=m.school_id AND a.meeting_id=m.id
         WHERE m.school_id=1
        """;
    private static final String HOST=" FROM campus_meeting m WHERE m.school_id=1 AND m.publisher_id=? AND m.id=?";
    private static MeetingWindow window(ResultSet r) throws SQLException {
        return new MeetingWindow(r.getObject("start_at",LocalDateTime.class),r.getObject("end_at",LocalDateTime.class),
            r.getObject("opens_at",LocalDateTime.class),r.getObject("closes_at",LocalDateTime.class));
    }
    private static Base base(ResultSet r,MeetingWindow w,LocalDateTime at) throws SQLException {
        return new Base(r.getLong("id"),r.getString("meeting_no"),r.getString("title"),r.getString("place"),
            w.start().toString(),w.end().toString(),w.opens().toString(),w.closes().toString(),r.getString("publisher_name"),
            r.getString("publisher_unit"),r.getTimestamp("created_at").toInstant().toString(),stamp(at),w.phase(at));
    }
    private static MeetingRow row(ResultSet r,LocalDateTime at) throws SQLException {
        var w=window(r);
        var signed=r.getObject("signed_at",LocalDateTime.class);
        return new MeetingRow(base(r,w,at),w.status(signed,at),stamp(signed));
    }
    List<MeetingRow> mine(Account actor,boolean desk) {
        if(!eligible(actor)) {
            if(desk) return List.of();
            throw forbidden();
        }
        var at=now();
        String filter=desk?" AND a.signed_at IS NULL AND m.closes_at>? ORDER BY m.opens_at,m.id":
            " ORDER BY (m.closes_at>? AND a.signed_at IS NULL) DESC,m.start_at DESC,m.id DESC";
        return db.query(COLUMNS+",a.signed_at "+JOIN+" AND a.user_id=?"+filter,(r,n)->row(r,at),actor.id(),at);
    }
    MeetingDetail detail(Account actor,long id) {
        if(!eligible(actor)) throw forbidden();
        var at=now();
        return db.query(COLUMNS+",a.signed_at,m.note "+JOIN+" AND a.user_id=? AND m.id=?",
            (r,n)->new MeetingDetail(row(r,at),r.getString("note"),tasks.extra(actor,id)),actor.id(),id)
            .stream().findFirst().orElseThrow(OfficeError::forbidden);
    }
    private static HostedRow summary(Base b,int total,int present,int late) {
        int missing=total-present-late;
        boolean closed=b.phase().equals("closed");
        return new HostedRow(b,total,present,late,closed?missing:0,closed?0:missing);
    }
    List<HostedRow> hosted(Account actor) {
        manager(actor);
        var at=now();
        return db.query(COLUMNS+"""
            ,COUNT(*) AS total,COUNT(a.signed_at) AS signed_count,
             COUNT(CASE WHEN a.signed_at < m.start_at + INTERVAL 1 MINUTE THEN 1 END) AS on_time
            """+JOIN+" AND m.publisher_id=? GROUP BY m.id ORDER BY m.id DESC",(r,n)->{
                int present=r.getInt("on_time");
                return summary(base(r,window(r),at),r.getInt("total"),present,r.getInt("signed_count")-present);
            },actor.id());
    }
    HostedDetail attendance(Account actor,long id) {
        manager(actor);
        var at=now();
        record Header(Base base,MeetingWindow window,String note) {}
        var header=db.query(COLUMNS+",m.note"+HOST,(r,n)->{
            var w=window(r);
            return new Header(base(r,w,at),w,r.getString("note"));
        },actor.id(),id).stream().findFirst().orElseThrow(OfficeError::forbidden);
        var people=db.query("""
            SELECT user_id,display_name,unit_name,signed_at FROM campus_meeting_attendee
            WHERE school_id=1 AND meeting_id=? ORDER BY unit_id,user_id
            """,(r,n)->{
                var signed=r.getObject("signed_at",LocalDateTime.class);
                return new Attendee(r.getLong(1),r.getString(2),r.getString(3),header.window().status(signed,at),stamp(signed));
            },id);
        int present=0,late=0;
        for(var p:people) {
            if(p.status().equals("present")) present++;
            if(p.status().equals("late")) late++;
        }
        return new HostedDetail(summary(header.base(),people.size(),present,late),header.note(),people,bookings.meetingBooking(id),tasks.extra(actor,id));
    }
    HostedDetail publish(Account actor,Map<String,Object> body) {
        manager(actor);
        var files=OfficeFiles.ids(body);
        var input=new HashMap<>(body);
        input.remove("attachmentIds");
        var request=BookingService.MeetingRequest.parse(input);
        var form=request.form();
        var hash=OfficeStore.digest(json.writeValueAsBytes(files.isEmpty()?request.hashInput():List.of(request.hashInput(),files)));
        db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,actor.id());
        var prior=db.query("SELECT id,request_hash FROM campus_meeting WHERE school_id=1 AND publisher_id=? AND request_id=?",
            (r,n)->{
                if(!Arrays.equals(hash,r.getBytes(2))) throw conflict("该请求号已用于其他会议内容，请刷新后重试");
                return r.getLong(1);
            },actor.id(),form.requestId());
        if(!prior.isEmpty()) return attendance(actor,prior.getFirst());

        var people=form.roster().resolve(directory.audience(actor));
        var w=form.window();
        if(!now().isBefore(w.closes())) throw invalid("签到截止时间应晚于当前时间");
        var no="HY-"+UUID.randomUUID().toString().replace("-","").substring(0,12).toUpperCase(Locale.ROOT);
        db.update("""
            INSERT INTO campus_meeting(school_id,meeting_no,publisher_id,publisher_name,publisher_unit,request_id,
                request_hash,title,place,note,start_at,end_at,opens_at,closes_at) VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,no,actor.id(),actor.name(),actor.unitName(),form.requestId(),hash,form.title(),form.place(),form.note(),
            w.start(),w.end(),w.opens(),w.closes());
        long id=store.insertedId();
        OfficeFiles.MEETING.bind(store,actor.id(),id,null,files);
        bookings.attach(actor,id,request,people.size(),hash);
        db.batchUpdate("""
            INSERT INTO campus_meeting_attendee(school_id,meeting_id,user_id,display_name,unit_id,unit_name)
            VALUES(1,?,?,?,?,?)
            """,people,200,(s,p)->{
                s.setLong(1,id); s.setLong(2,p.id()); s.setString(3,p.name()); s.setLong(4,p.unitId()); s.setString(5,p.unitName());
            });
        store.audit(actor.id(),"meeting_publish",id);
        wx.meeting(id,people);
        return attendance(actor,id);
    }

    MeetingCode issue(Account actor,long id,Map<String,Object> body) {
        manager(actor);
        new Fields(body).only();
        var w=db.query("SELECT start_at,end_at,opens_at,closes_at"+HOST,
            (r,n)->window(r),actor.id(),id).stream().findFirst().orElseThrow(OfficeError::forbidden);
        var at=now();
        var expires=w.expires(at);
        var code=prefix(id)+store.randomString(32);
        db.update("DELETE FROM campus_meeting_code WHERE school_id=1 AND expires_at<=? LIMIT 200",at);
        db.update("INSERT INTO campus_meeting_code(school_id,meeting_id,code_hash,issued_at,expires_at) VALUES(1,?,?,?,?)",
            id,store.tokenHash(code),at,expires);
        return new MeetingCode(code,stamp(at),stamp(expires));
    }

    MeetingDetail checkIn(Account actor,long id,Map<String,Object> body) {
        if(!eligible(actor)) throw forbidden();
        // Lock only the authenticated attendee. Other attendees can scan simultaneously.
        var where=" WHERE school_id=1 AND meeting_id=? AND user_id=?";
        var signed=db.query("SELECT signed_at FROM campus_meeting_attendee"+where+" FOR UPDATE",
            (r,n)->r.getObject(1)!=null,id,actor.id()).stream().findFirst().orElseThrow(OfficeError::forbidden);
        var code=scan(id,body);
        var w=db.queryForObject("SELECT start_at,end_at,opens_at,closes_at FROM campus_meeting WHERE school_id=1 AND id=?",
            (r,n)->window(r),id);
        var at=now();
        w.requireOpen(at);
        if(store.count("""
            SELECT COUNT(*) FROM campus_meeting_code WHERE school_id=1 AND meeting_id=? AND code_hash=?
            AND issued_at<=? AND expires_at>?
            """,id,store.tokenHash(code),at,at)==0) throw conflict("二维码无效或已过期，请重新扫描现场二维码");
        if(!signed) {
            db.update("UPDATE campus_meeting_attendee SET signed_at=?"+where,at,id,actor.id());
            store.audit(actor.id(),"meeting_check_in",id);
        }
        return detail(actor,id);
    }
}
