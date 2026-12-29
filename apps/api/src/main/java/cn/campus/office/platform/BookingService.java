package cn.campus.office.platform;

import java.sql.*;
import java.time.LocalDateTime;
import java.util.*;
import com.fasterxml.jackson.annotation.JsonUnwrapped;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.platform.VenueRules.*;

@Service @Profile("local")
class BookingService {
    private final VenueService venues;
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final WxEvents wx;
    BookingService(VenueService venues,WxEvents wx) {
        this.wx=wx;
        this.venues=venues; this.store=venues.store; this.db=venues.db;
    }
    record BookingRow(long id,String no,int version,long venueId,String venueName,String location,String start,
        String end,int people,String purpose,String applicant,String unitName,String state,boolean mine,boolean todo,
        List<String> actions,Long meetingId,String meetingNo,String meetingTitle,boolean direct,String createdAt,String updatedAt) {}
    record Event(int version,String action,String actor,String note,String createdAt) {}
    record Detail(@JsonUnwrapped BookingRow row,List<Event> events,String now) {}
    record Input(Slot slot,String purpose) {
        static Input parse(Fields f) { return new Input(Slot.parse(f),f.text("purpose",300)); }
    }
    private static final String SELECT="""
        SELECT b.*,m.meeting_no,m.title AS meeting_title
        FROM campus_booking b LEFT JOIN campus_meeting m ON m.school_id=b.school_id AND m.id=b.meeting_id
        WHERE b.school_id=1
        """;
    private static BookingRow row(ResultSet r,Account actor,LocalDateTime at) throws SQLException {
        var slot=VenueService.slot(r);
        var state=VenueRules.state(r.getString("state"),slot,at);
        boolean mine=actor.id()==r.getLong("owner_id");
        boolean manager=admin(actor);
        var linked=r.getObject("meeting_id",Long.class);
        var actions=VenueRules.actions(state,manager,mine,linked!=null,slot.start(),at);
        return new BookingRow(r.getLong("id"),r.getString("booking_no"),r.getInt("version_no"),slot.venueId(),
            r.getString("venue_name"),r.getString("location"),slot.start().toString(),slot.end().toString(),slot.people(),
            r.getString("purpose"),r.getString("applicant"),r.getString("unit_name"),state,mine,
            actions.contains("approve") || actions.contains("resubmit"),actions,linked,r.getString("meeting_no"),
            r.getString("meeting_title"),r.getBoolean("direct"),r.getTimestamp("created_at").toInstant().toString(),
            r.getTimestamp("updated_at").toInstant().toString());
    }
    List<BookingRow> list(Account a,boolean desk) {
        if(desk && !admin(a) && !AnnouncementRules.eligible(a)) return List.of();
        reader(a);
        var at=LeaveFlow.now();
        if(desk && admin(a)) return db.query(SELECT+"""
             AND b.state='pending' AND b.owner_id<>? AND b.start_at>=? ORDER BY b.start_at,b.id
            """,(r,n)->row(r,a,at),a.id(),at);
        return db.query(SELECT+(admin(a)?"":" AND b.owner_id=?")+" ORDER BY b.updated_at DESC,b.id DESC",
            (r,n)->row(r,a,at),admin(a)?new Object[0]:new Object[]{a.id()});
    }
    static Optional<BookingRow> find(JdbcTemplate db,Account a,long id) {
        if(!admin(a) && !AnnouncementRules.eligible(a)) return Optional.empty();
        var at=LeaveFlow.now();
        return db.query(SELECT+" AND b.id=? AND (? OR b.owner_id=?)",
            (r,n)->row(r,a,at),id,admin(a),a.id()).stream().findFirst();
    }
    private BookingRow get(Account a,long id,boolean lock) {
        reader(a);
        if(lock && db.queryForList("SELECT id FROM campus_booking WHERE school_id=1 AND id=? FOR UPDATE",Long.class,id).isEmpty())
            throw forbidden();
        return find(db,a,id).orElseThrow(OfficeError::forbidden);
    }
    Detail detail(Account a,long id) {
        var row=get(a,id,false);
        var events=db.query("""
            SELECT version_no,event_action,actor_name,note,created_at FROM campus_booking_event
            WHERE school_id=1 AND booking_id=? ORDER BY version_no
            """,(r,n)->new Event(r.getInt(1),r.getString(2),r.getString(3),r.getString(4),r.getTimestamp(5).toInstant().toString()),id);
        return new Detail(row,events,LeaveFlow.now().toString());
    }
    private void event(Account a,long id,int version,String action,String note) {
        db.update("""
            INSERT INTO campus_booking_event(school_id,booking_id,version_no,event_action,actor_id,actor_name,note)
            VALUES(1,?,?,?,?,?,?)
            """,id,version,action,a.id(),a.name(),note);
        store.audit(a.id(),"booking_"+action,id);
        wx.booking(a,id,version,action);
    }
    private long insert(Account a,String request,byte[] hash,Venue v,Input input,Long meeting) {
        var no="CG-"+UUID.randomUUID().toString().replace("-","").substring(0,12).toUpperCase(Locale.ROOT);
        var s=input.slot();
        db.update("""
            INSERT INTO campus_booking(school_id,booking_no,owner_id,applicant,unit_name,request_id,request_hash,
                venue_id,venue_name,location,start_at,end_at,people,purpose,state,meeting_id,direct)
            VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,no,a.id(),a.name(),a.unitName(),request,hash,v.id(),v.name(),v.location(),s.start(),s.end(),
            s.people(),input.purpose(),meeting==null?"pending":"approved",meeting,meeting!=null);
        long id=store.insertedId();
        event(a,id,1,"create",meeting==null?"":"会议发布时直接占用");
        return id;
    }
    Detail create(Account a,Map<String,Object> body) {
        if(!AnnouncementRules.eligible(a)) throw forbidden();
        var f=new Fields(body).only("requestId","venueId","start","end","people","purpose");
        var request=AnnouncementRules.requestId(f);
        var input=Input.parse(f);
        var hash=OfficeStore.digest(venues.json.writeValueAsBytes(input));
        venues.serialize(a);
        var prior=db.query("SELECT id,request_hash FROM campus_booking WHERE school_id=1 AND owner_id=? AND request_id=?",
            (r,n)->VenueService.replay(r,hash),a.id(),request);
        if(!prior.isEmpty()) return detail(a,prior.getFirst());
        var v=venues.requireFree(input.slot(),a.id());
        return detail(a,insert(a,request,hash,v,input,null));
    }
    private static Slot period(BookingRow b) {
        return new Slot(b.venueId(),LeaveFlow.time(b.start()),LeaveFlow.time(b.end()),b.people());
    }
    Detail act(Account a,long id,Map<String,Object> body) {
        var f=new Fields(body);
        var action=f.text("action",10);
        // Match the lock order used by meeting publication and venue edits.
        venues.serialize(a);
        var b=get(a,id,true);
        if(f.id("version")!=b.version()) throw conflict("预约已更新，请刷新后重试");
        if(!b.actions().contains(action)) {
            if(!Set.of("approve","cancel","return","resubmit").contains(action)) throw invalid("不支持的预约操作");
            if(!admin(a) && Set.of("approve","return").contains(action) || !b.mine() && action.equals("resubmit")
                || !admin(a) && b.meetingId()!=null) throw forbidden();
            throw conflict("当前状态或时段已不允许此操作，请刷新");
        }
        String reason=note(f,300);
        if(action.equals("resubmit")) {
            f.only("version","action","note","venueId","start","end","people","purpose");
            var input=Input.parse(f);
            var s=input.slot();
            var v=venues.requireFree(s,a.id());
            db.update("""
                UPDATE campus_booking SET state='pending',version_no=version_no+1,venue_id=?,venue_name=?,location=?,
                    start_at=?,end_at=?,people=?,purpose=? WHERE school_id=1 AND id=?
                """,v.id(),v.name(),v.location(),s.start(),s.end(),s.people(),input.purpose(),id);
        } else {
            String next;
            if(action.equals("cancel") && b.meetingId()!=null) {
                f.only("version","action","note","replacementPlace");
                var replacement=f.text("replacementPlace",120);
                var venue=venues.find(b.venueId(),true);
                if(!LeaveFlow.now().isBefore(period(b).start())) throw conflict("已到使用时间，不能取消关联场地");
                if(replacement.equals(venue.name()) || replacement.equals(venue.meetingPlace()))
                    throw invalid("请填写不同的替代地点或线上参会方式");
                db.update("UPDATE campus_meeting SET place=? WHERE school_id=1 AND id=?",replacement,b.meetingId());
                store.audit(a.id(),"meeting_relocate",b.meetingId());
                wx.relocate(b.meetingId());
                next="cancelled";
            } else {
                f.only("version","action","note");
                switch(action) {
                    case "approve" -> {
                        var v=venues.requireFree(period(b),0);
                        if(!v.name().equals(b.venueName()) || !v.location().equals(b.location()))
                            throw conflict("场馆名称或地点已更改，请退回申请人重新核对");
                        next="approved";
                    }
                    case "return" -> {
                        if(reason.isEmpty()) throw invalid("请填写退回原因");
                        next="returned";
                    }
                    case "cancel" -> {
                        venues.find(b.venueId(),true);
                        next="cancelled";
                    }
                    default -> throw invalid("预约操作无效");
                }
            }
            db.update("UPDATE campus_booking SET state=?,version_no=version_no+1 WHERE school_id=1 AND id=?",next,id);
        }
        event(a,id,b.version()+1,action,reason);
        return detail(a,id);
    }

    Long meetingBooking(long id) {
        return db.queryForList("SELECT id FROM campus_booking WHERE school_id=1 AND meeting_id=? AND state IN ('approved','completed')",
            Long.class,id).stream().findFirst().orElse(null);
    }
    record MeetingRequest(MeetingWindow.Create form,Long venueId,Long bookingId) {
        static MeetingRequest parse(Map<String,Object> body) {
            var fields=new Fields(body);
            var venue=body.containsKey("venueId")?fields.id("venueId"):null;
            var booking=body.containsKey("bookingId")?fields.id("bookingId"):null;
            if(venue!=null && booking!=null) throw invalid("会议只能选择场馆或已批准的预约之一");
            var original=new HashMap<>(body);
            original.remove("venueId");
            original.remove("bookingId");
            return new MeetingRequest(MeetingWindow.Create.parse(original),venue,booking);
        }
        // Preserve the request hash of meetings published before the venue module.
        Object hashInput() { return venueId==null && bookingId==null ? form : this; }
    }
    // Called within the meeting publication transaction. Any conflict rolls back the meeting too.
    void attach(Account a,long meetingId,MeetingRequest request,int people,byte[] hash) {
        if(request.venueId()==null && request.bookingId()==null) return;
        var w=request.form().window();
        Venue venue;
        if(request.venueId()!=null) {
            var slot=new Slot(request.venueId(),w.start(),w.end(),people);
            venue=venues.requireFree(slot,0);
            insert(a,"meeting-"+meetingId,hash,venue,new Input(slot,request.form().title()),meetingId);
        } else {
            var b=get(a,request.bookingId(),true);
            var slot=period(b);
            venue=venues.find(slot.venueId(),true);
            if(!b.state().equals("approved") || b.meetingId()!=null || slot.start().isBefore(LeaveFlow.now()))
                throw conflict("请选择未开始、尚未关联会议的已批准预约");
            if(w.start().isBefore(slot.start()) || w.end().isAfter(slot.end()) || people>slot.people())
                throw conflict("会议时间或参会人数超出预约范围");
            db.update("UPDATE campus_booking SET meeting_id=?,version_no=version_no+1 WHERE school_id=1 AND id=?",
                meetingId,b.id());
            event(a,b.id(),b.version()+1,"link","关联会议："+request.form().title());
        }
        db.update("UPDATE campus_meeting SET place=? WHERE school_id=1 AND id=?",venue.meetingPlace(),meetingId);
    }
}
