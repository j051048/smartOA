package cn.campus.office.platform;

import java.sql.*;
import java.time.LocalDateTime;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.VenueRules.Period;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.platform.VenueRules.*;

@Service @Profile("local")
class VenueService {
    final OfficeStore store;
    final JdbcTemplate db;
    final ObjectMapper json;
    VenueService(OfficeStore store,ObjectMapper json) {
        this.store=store; this.db=store.db; this.json=json;
    }
    record Catalog(String now,List<Venue> venues) {}
    record Availability(String date,String now,List<Period> open,List<Period> busy,List<Period> free) {}
    record Check(boolean available,String reason,String now,List<Period> conflicts,int pending) {}
    private static final String SELECT="""
        SELECT id,version_no,name,location,capacity,note,enabled,hours_json FROM campus_venue WHERE school_id=1
        """;
    private Venue read(ResultSet r,int n) throws SQLException {
        return new Venue(r.getLong(1),r.getLong(2),r.getString(3),r.getString(4),r.getInt(5),r.getString(6),
            r.getBoolean(7),List.of(json.readValue(r.getString(8),Hours[].class)));
    }
    Catalog catalog(Account a) {
        reader(a);
        return new Catalog(LeaveFlow.now().toString(),db.query(SELECT+(admin(a)?"":" AND enabled=1")+" ORDER BY id",this::read));
    }
    Venue find(long id,boolean lock) {
        return db.query(SELECT+" AND id=?"+(lock?" FOR UPDATE":""),this::read,id).stream()
            .findFirst().orElseThrow(OfficeError::missing);
    }
    void serialize(Account a) {
        db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,a.id());
    }
    static long replay(ResultSet r,byte[] expected) throws SQLException {
        if(!Arrays.equals(expected,r.getBytes(2))) throw conflict("该请求号已用于其他内容，请刷新后重试");
        return r.getLong(1);
    }
    Venue save(Account a,long id,Map<String,Object> body) {
        AnnouncementRules.manager(a);
        var f=new Fields(body).only("name","location","capacity","note","enabled","hours",id==0?"requestId":"version");
        var v=Venue.parse(f,id);
        String hours=json.writeValueAsString(v.hours());
        serialize(a);
        if(id==0) {
            var key=AnnouncementRules.requestId(f);
            var hash=OfficeStore.digest(json.writeValueAsBytes(v));
            var prior=db.query("SELECT id,request_hash FROM campus_venue WHERE school_id=1 AND creator_id=? AND request_id=?",
                (r,n)->replay(r,hash),a.id(),key);
            if(!prior.isEmpty()) return find(prior.getFirst(),false);
            db.update("""
                INSERT INTO campus_venue(school_id,creator_id,request_id,request_hash,name,location,capacity,note,enabled,hours_json)
                VALUES(1,?,?,?,?,?,?,?,?,?)
                """,a.id(),key,hash,v.name(),v.location(),v.capacity(),v.note(),v.enabled(),hours);
            id=store.insertedId();
            store.audit(a.id(),"venue_create",id);
        } else {
            var old=find(id,true);
            if(old.version()!=v.version()) throw conflict("场馆已更新，请刷新后重试");
            var active=db.query("""
                SELECT venue_id,start_at,end_at,people FROM campus_booking
                WHERE school_id=1 AND venue_id=? AND state='approved' AND end_at>?
                """,(r,n)->slot(r),id,LeaveFlow.now());
            for(var s:active) {
                if(!v.enabled() || !old.name().equals(v.name()) || !old.location().equals(v.location())
                    || v.capacity()<s.people() || !v.covers(s))
                    throw conflict("调整会影响已批准的预约或会议，请先处理场地占用");
            }
            db.update("""
                UPDATE campus_venue SET version_no=version_no+1,name=?,location=?,capacity=?,note=?,enabled=?,hours_json=?
                WHERE school_id=1 AND id=?
                """,v.name(),v.location(),v.capacity(),v.note(),v.enabled(),hours,id);
            store.audit(a.id(),"venue_update",id);
        }
        return find(id,false);
    }
    static Slot slot(ResultSet r) throws SQLException {
        return new Slot(r.getLong("venue_id"),r.getObject("start_at",LocalDateTime.class),
            r.getObject("end_at",LocalDateTime.class),r.getInt("people"));
    }
    private static final String OVERLAP="""
        FROM campus_booking WHERE school_id=1 AND venue_id=? AND start_at<? AND end_at>?
        """;
    Availability availability(Account a,long id,String date) {
        reader(a);
        var day=Schedule.day(date);
        var v=find(id,false);
        if(!v.enabled() && !admin(a)) throw forbidden();
        var now=LeaveFlow.now();
        var open=v.enabled()?v.open(day.getDayOfWeek().getValue()):List.<Period>of();
        var busy=db.query("SELECT start_at,end_at "+OVERLAP+" AND state='approved' ORDER BY start_at",
            (r,n)->clip(day,r.getObject(1,LocalDateTime.class),r.getObject(2,LocalDateTime.class)),
            id,day.plusDays(1).atStartOfDay(),day.atStartOfDay());
        String from=day.isBefore(now.toLocalDate())?"24:00":day.isAfter(now.toLocalDate())?"00:00":now.toLocalTime().toString();
        return new Availability(date,now.toString(),open,busy,subtract(open,busy,from));
    }
    Check check(Account a,Map<String,Object> body) {
        reader(a);
        var slot=Slot.parse(new Fields(body).only("venueId","start","end","people"));
        var v=find(slot.venueId(),false);
        if(!v.enabled() && !admin(a)) throw forbidden();
        return inspect(v,slot,LeaveFlow.now(),a.id());
    }
    private Check inspect(Venue venue,Slot slot,LocalDateTime at,long owner) {
        var reason=slot.issue(venue,at);
        var busy=db.query("SELECT start_at,end_at "+OVERLAP+" AND state='approved' ORDER BY start_at",
            (r,n)->new Period(r.getObject(1,LocalDateTime.class).toString(),r.getObject(2,LocalDateTime.class).toString()),
            venue.id(),slot.end(),slot.start());
        var pending=db.queryForList("SELECT owner_id "+OVERLAP+" AND state='pending' AND start_at>=?",
            Long.class,venue.id(),slot.end(),slot.start(),at);
        if(reason.isEmpty() && !busy.isEmpty()) reason="该时段已有获批预约或会议，请改选空闲时间";
        if(reason.isEmpty() && pending.contains(owner)) reason="您在此时段已有待审批的预约";
        return new Check(reason.isEmpty(),reason,at.toString(),busy,pending.size());
    }
    // Every occupancy writer first locks the same venue. Recheck against committed bookings after waiting.
    Venue requireFree(Slot slot,long applicant) {
        var v=find(slot.venueId(),true);
        var check=inspect(v,slot,LeaveFlow.now(),applicant);
        if(!check.available()) throw conflict(check.reason());
        return v;
    }
}
