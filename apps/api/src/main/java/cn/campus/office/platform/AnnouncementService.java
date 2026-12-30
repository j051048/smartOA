package cn.campus.office.platform;

import java.sql.*;
import java.time.*;
import java.util.*;
import java.util.stream.Collectors;
import com.fasterxml.jackson.annotation.JsonUnwrapped;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.platform.AnnouncementRules.*;

@Service @Profile("local")
class AnnouncementService {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final WxEvents wx;
    AnnouncementService(OfficeStore store,ObjectMapper json,WxEvents wx) {
        this.wx=wx;
        this.store=store; this.db=store.db; this.json=json;
    }
    record InboxRow(long id,String no,String title,String publisher,String unitName,String due,String createdAt,
                    boolean overdue,String readAt,String ackAt,boolean unread,int remindCount,String lastRemindAt) {}
    record InboxDetail(@JsonUnwrapped InboxRow row,String body,List<OfficeFiles.File> files) {}
    record SentRow(long id,String no,String title,String publisher,String unitName,String due,String createdAt,
                   boolean overdue,int total,int readCount,int ackCount,int remindCount,String lastRemindAt) {}
    record Recipient(long id,String name,String unitName,String readAt,String ackAt,int remindCount,
                     String lastRemindAt,boolean available) {}
    record SentDetail(@JsonUnwrapped SentRow row,String body,List<Recipient> recipients,List<OfficeFiles.File> files) {}
    record ReminderResult(int sent,SentDetail detail) {}

    Audience audience(Account actor) {
        manager(actor);
        var units=db.query("SELECT id,name FROM campus_org_unit WHERE school_id=1 ORDER BY id",
            (r,n)->new Unit(r.getLong(1),r.getString(2)));
        var users=store.accounts(null).stream().filter(AnnouncementRules::eligible)
            .map(a->new Person(a.id(),a.name(),a.unitId(),a.unitName())).toList();
        return new Audience(units,users,today().toString());
    }

    private static String time(ResultSet r,String key) throws SQLException {
        var value=r.getTimestamp(key);
        return value==null?null:value.toInstant().toString();
    }
    private static final String INBOX="""
        SELECT a.id,a.announcement_no,a.title,a.publisher_name,a.publisher_unit,a.due_date,a.created_at,
               r.first_read_at,r.ack_at,r.attention,r.remind_count,r.last_remind_at
        """;
    private static final String OWN="""
         FROM campus_announcement_receipt r JOIN campus_announcement a
           ON r.school_id=a.school_id AND r.announcement_id=a.id
         WHERE r.school_id=1 AND r.recipient_id=?
        """;
    private InboxRow inboxRow(ResultSet r,LocalDate today) throws SQLException {
        var due=r.getObject("due_date",LocalDate.class);
        var ack=time(r,"ack_at");
        return new InboxRow(r.getLong("id"),r.getString("announcement_no"),r.getString("title"),
            r.getString("publisher_name"),r.getString("publisher_unit"),due.toString(),time(r,"created_at"),
            ack==null && due.isBefore(today),time(r,"first_read_at"),ack,r.getBoolean("attention"),
            r.getInt("remind_count"),time(r,"last_remind_at"));
    }
    List<InboxRow> inbox(Account actor,boolean desk) {
        if(!eligible(actor)) {
            if(desk) return List.of();
            throw forbidden();
        }
        var day=today();
        return db.query(INBOX+OWN+(desk?" AND r.ack_at IS NULL ORDER BY a.due_date,a.id DESC":
            " ORDER BY COALESCE(r.last_remind_at,a.created_at) DESC,a.id DESC"),
            (r,n)->inboxRow(r,day),actor.id());
    }

    // A row lock serializes opening, acknowledging and reminders for this recipient.
    InboxDetail receive(Account actor,long id,boolean ack,Map<String,Object> body) {
        if(!eligible(actor)) throw forbidden();
        new Fields(body).only();
        record State(boolean opened,boolean acknowledged,boolean attention) {}
        String where=" WHERE school_id=1 AND announcement_id=? AND recipient_id=?";
        var state=db.query("SELECT first_read_at,ack_at,attention FROM campus_announcement_receipt"+where+" FOR UPDATE",
            (r,n)->new State(r.getTimestamp(1)!=null,r.getTimestamp(2)!=null,r.getBoolean(3)),id,actor.id())
            .stream().findFirst().orElseThrow(OfficeError::forbidden);
        if(ack && !state.opened()) throw conflict("请先打开并阅读通知，再确认收到");
        if(ack ? !state.acknowledged() : state.attention()) {
            var set=ack?"ack_at=UTC_TIMESTAMP(3)":"first_read_at=COALESCE(first_read_at,UTC_TIMESTAMP(3))";
            db.update("UPDATE campus_announcement_receipt SET attention=0,"+set+where,id,actor.id());
            store.audit(actor.id(),ack?"announcement_ack":"announcement_open",id);
        }
        return db.queryForObject(INBOX+",a.body "+OWN+" AND a.id=?",
            (r,n)->new InboxDetail(inboxRow(r,today()),r.getString("body"),OfficeFiles.NOTICE.list(store,id)),actor.id(),id);
    }

    private static final String HEADER="""
        SELECT a.id,a.announcement_no,a.title,a.publisher_name,a.publisher_unit,a.due_date,a.created_at,
               a.remind_count,a.last_remind_at
        """;
    private SentRow sentRow(ResultSet r,int total,int read,int ack,LocalDate day) throws SQLException {
        var due=r.getObject("due_date",LocalDate.class);
        return new SentRow(r.getLong("id"),r.getString("announcement_no"),r.getString("title"),
            r.getString("publisher_name"),r.getString("publisher_unit"),due.toString(),time(r,"created_at"),
            ack<total && due.isBefore(day),total,read,ack,r.getInt("remind_count"),time(r,"last_remind_at"));
    }
    List<SentRow> sent(Account actor) {
        manager(actor);
        var day=today();
        return db.query(HEADER+"""
            ,COUNT(*) AS total,COUNT(r.first_read_at) AS opened,COUNT(r.ack_at) AS acked
            FROM campus_announcement a JOIN campus_announcement_receipt r
             ON r.school_id=a.school_id AND r.announcement_id=a.id
            WHERE a.school_id=1 AND a.publisher_id=? GROUP BY a.id ORDER BY a.id DESC
            """,(r,n)->sentRow(r,r.getInt("total"),r.getInt("opened"),r.getInt("acked"),day),actor.id());
    }

    private static final String PUBLISHED=" FROM campus_announcement a WHERE a.school_id=1 AND a.publisher_id=? AND a.id=?";
    SentDetail detail(Account actor,long id) {
        manager(actor);
        return db.query(HEADER+",a.body"+PUBLISHED,(r,n)->{
            var people=recipients(id,false);
            int read=0,acked=0;
            for(var p:people) {
                if(p.readAt()!=null) read++;
                if(p.ackAt()!=null) acked++;
            }
            return new SentDetail(sentRow(r,people.size(),read,acked,today()),r.getString("body"),people,OfficeFiles.NOTICE.list(store,id));
        },actor.id(),id).stream().findFirst().orElseThrow(OfficeError::forbidden);
    }
    private List<Recipient> recipients(long id,boolean lock) {
        var active=store.accounts(null).stream().filter(AnnouncementRules::eligible).map(Account::id).collect(Collectors.toSet());
        return db.query("""
            SELECT recipient_id,recipient_name,unit_name,first_read_at,ack_at,remind_count,last_remind_at
            FROM campus_announcement_receipt WHERE school_id=1 AND announcement_id=? ORDER BY unit_id,recipient_id
            """+(lock?" FOR UPDATE":""),(r,n)->new Recipient(r.getLong(1),r.getString(2),r.getString(3),
            time(r,"first_read_at"),time(r,"ack_at"),r.getInt("remind_count"),time(r,"last_remind_at"),
            active.contains(r.getLong(1))),id);
    }
    private record Replay(long result,byte[] hash) {
        long check(byte[] expected) {
            if(!Arrays.equals(hash,expected)) throw conflict("该请求号已用于其他内容，请刷新后重试");
            return result;
        }
    }
    SentDetail publish(Account actor,Map<String,Object> body) {
        manager(actor);
        var files=OfficeFiles.ids(body);
        var input=new HashMap<>(body);
        input.remove("attachmentIds");
        var form=Publish.parse(input);
        var hash=OfficeStore.digest(json.writeValueAsBytes(files.isEmpty()?form:List.of(form,files)));
        db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,actor.id());
        var prior=db.query("SELECT id,request_hash FROM campus_announcement WHERE school_id=1 AND publisher_id=? AND request_id=?",
            (r,n)->new Replay(r.getLong(1),r.getBytes(2)),actor.id(),form.requestId());
        if(!prior.isEmpty()) return detail(actor,prior.getFirst().check(hash));
        var targets=form.resolve(audience(actor));
        var no="TZ-"+UUID.randomUUID().toString().replace("-","").substring(0,12).toUpperCase(Locale.ROOT);
        db.update("""
            INSERT INTO campus_announcement(school_id,announcement_no,publisher_id,publisher_name,publisher_unit,
                request_id,request_hash,title,body,due_date) VALUES(1,?,?,?,?,?,?,?,?,?)
            """,no,actor.id(),actor.name(),actor.unitName(),form.requestId(),hash,form.title(),form.body(),form.due());
        long id=store.insertedId();
        OfficeFiles.NOTICE.bind(store,actor.id(),id,null,files);
        db.batchUpdate("""
            INSERT INTO campus_announcement_receipt(school_id,announcement_id,recipient_id,recipient_name,unit_id,unit_name)
            VALUES(1,?,?,?,?,?)
            """,targets,200,(s,p)->{
            s.setLong(1,id); s.setLong(2,p.id()); s.setString(3,p.name()); s.setLong(4,p.unitId()); s.setString(5,p.unitName());
        });
        store.audit(actor.id(),"announcement_publish",id);
        wx.announcement(id,targets);
        return detail(actor,id);
    }

    ReminderResult remind(Account actor,long id,Map<String,Object> body) {
        manager(actor);
        var form=Reminder.parse(body);
        var hash=OfficeStore.digest(json.writeValueAsBytes(form));
        if(db.queryForList("SELECT a.id"+PUBLISHED+" FOR UPDATE",Long.class,actor.id(),id).isEmpty()) throw forbidden();
        var prior=db.query("""
            SELECT sent_count,request_hash FROM campus_announcement_reminder
            WHERE school_id=1 AND announcement_id=? AND request_id=?
            """,(r,n)->new Replay(r.getLong(1),r.getBytes(2)),id,form.requestId());
        if(!prior.isEmpty()) return new ReminderResult((int)prior.getFirst().check(hash),detail(actor,id));

        var wanted=new HashSet<>(form.userIds());
        var reminders=new LinkedHashMap<Long,Integer>();
        for(var p:recipients(id,true)) {
            if(wanted.remove(p.id()) && p.ackAt()==null && p.available()) reminders.put(p.id(),p.remindCount()+1);
        }
        if(!wanted.isEmpty()) throw invalid("只能催办本通知的收件人");
        var ids=List.copyOf(reminders.keySet());
        var now=db.queryForObject("SELECT UTC_TIMESTAMP(3)",Timestamp.class);
        if(!ids.isEmpty()) {
            db.batchUpdate("""
                UPDATE campus_announcement_receipt SET attention=1,remind_count=remind_count+1,last_remind_at=?
                WHERE school_id=1 AND announcement_id=? AND recipient_id=? AND ack_at IS NULL
                """,ids,200,(s,target)->{s.setTimestamp(1,now);s.setLong(2,id);s.setLong(3,target);});
            db.update("UPDATE campus_announcement SET remind_count=remind_count+1,last_remind_at=? WHERE school_id=1 AND id=?",now,id);
            store.audit(actor.id(),"announcement_remind",id);
            wx.remind(id,reminders);
        }
        db.update("""
            INSERT INTO campus_announcement_reminder(school_id,announcement_id,request_id,request_hash,sent_count,target_ids,created_at)
            VALUES(1,?,?,?,?,?,?)
            """,id,form.requestId(),hash,ids.size(),json.writeValueAsString(ids),now);
        return new ReminderResult(ids.size(),detail(actor,id));
    }
}
