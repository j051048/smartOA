package cn.campus.office.platform;

import java.time.LocalDate;
import java.time.LocalTime;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class ScheduleService {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final ObjectMapper mapper;
    private final LeaveService leaves;
    ScheduleService(OfficeStore store,ObjectMapper mapper,LeaveService leaves) {
        this.leaves=leaves;
        this.store=store; db=store.db; this.mapper=mapper;
    }

    private static final String OWN="""
        SELECT id,version_no,event_date,start_time,end_time,title,place,note,in_todo,state,updated_at
        FROM campus_schedule WHERE school_id=1 AND owner_id=?
        """;
    private static final String ORDER=" ORDER BY event_date,start_time,id";
    private static final RowMapper<Schedule> ROW=(r,n)->new Schedule(
        r.getLong("id"),r.getLong("version_no"),r.getObject("event_date",LocalDate.class).toString(),
        r.getObject("start_time",LocalTime.class).toString(),r.getObject("end_time",LocalTime.class).toString(),
        r.getString("title"),r.getString("place"),r.getString("note"),r.getBoolean("in_todo"),
        r.getString("state"),r.getTimestamp("updated_at").toInstant().toString(),null);

    List<Schedule> personal(Account actor,Schedule.Range range) {
        return db.query(OWN+" AND event_date BETWEEN ? AND ? AND state<>'cancelled'"+ORDER,
            ROW,actor.id(),range.from(),range.to());
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public List<Schedule> range(Account actor,Schedule.Range range) {
        var rows=personal(actor,range);
        rows.addAll(leaves.calendar(actor,range));
        rows.sort(Comparator.comparing(Schedule::date).thenComparing(Schedule::start).thenComparingLong(Schedule::id));
        return rows;
    }
    List<Schedule> tasks(Account actor) {
        return db.query(OWN+" AND in_todo=1 AND state='open'"+ORDER,ROW,actor.id());
    }
    int todayCount(Account actor,LocalDate today) {
        return db.queryForObject("""
            SELECT COUNT(*) FROM campus_schedule WHERE school_id=1 AND owner_id=? AND event_date=? AND state<>'cancelled'
            """,Integer.class,actor.id(),today)+leaves.calendar(actor,new Schedule.Range(today,today)).size();
    }

    // Recheck the token, then serialize writes per owner, including simultaneous creates with the same key.
    private long lockOwner(String token) {
        long owner=store.writing(token,false).id();
        return db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,owner);
    }
    private Schedule own(long owner,long id) {
        return db.query(OWN+" AND id=?",ROW,owner,id).stream().findFirst().orElseThrow(OfficeError::forbidden);
    }
    private record Existing(long id,byte[] hash) {}

    @Transactional(isolation=Isolation.READ_COMMITTED)
    public Schedule create(String token,Schedule.Create request) {
        long owner=lockOwner(token);
        var input=request.input();
        byte[] hash=OfficeStore.digest(mapper.writeValueAsBytes(input));
        var existing=db.query("""
            SELECT id,request_hash FROM campus_schedule WHERE school_id=1 AND owner_id=? AND request_id=?
            """,(r,n)->new Existing(r.getLong(1),r.getBytes(2)),owner,request.requestId());
        if(!existing.isEmpty()) {
            var prior=existing.getFirst();
            if(!Arrays.equals(hash,prior.hash)) throw conflict("同一请求号不能用于不同日程");
            var current=own(owner,prior.id);
            if(current.state().equals("cancelled")) throw conflict("此日程已取消，请重新创建");
            return current;
        }
        db.update("""
            INSERT INTO campus_schedule(school_id,owner_id,request_id,request_hash,event_date,start_time,end_time,
                title,place,note,in_todo) VALUES(1,?,?,?,?,?,?,?,?,?,?)
            """,owner,request.requestId(),hash,input.date(),input.start()+":00",input.end()+":00",
            input.title(),input.place(),input.note(),input.inTodo());
        long id=store.insertedId();
        store.audit(owner,"schedule_create",id);
        return own(owner,id);
    }

    @Transactional(isolation=Isolation.READ_COMMITTED)
    public Schedule edit(String token,long id,Schedule.Edit edit) {
        long owner=lockOwner(token);
        own(owner,id).checkEdit(edit);
        var input=edit.input();
        if(db.update("""
            UPDATE campus_schedule SET event_date=?,start_time=?,end_time=?,title=?,place=?,note=?,in_todo=?,
              version_no=version_no+1 WHERE school_id=1 AND owner_id=? AND id=? AND version_no=? AND state='open'
            """,input.date(),input.start()+":00",input.end()+":00",input.title(),input.place(),input.note(),
            input.inTodo(),owner,id,edit.version())!=1) throw conflict("日程已变更，请刷新后再操作");
        store.audit(owner,"schedule_edit",id);
        return own(owner,id);
    }

    @Transactional(isolation=Isolation.READ_COMMITTED)
    public Schedule change(String token,long id,Schedule.Change change) {
        long owner=lockOwner(token);
        var current=own(owner,id);
        current.checkChange(change);
        if(db.update("""
            UPDATE campus_schedule SET state=?,version_no=version_no+1
            WHERE school_id=1 AND owner_id=? AND id=? AND version_no=? AND state=?
            """,change.state(),owner,id,change.version(),current.state())!=1)
            throw conflict("日程已变更，请刷新后再操作");
        store.audit(owner,"schedule_"+change.state(),id);
        return own(owner,id);
    }
}
