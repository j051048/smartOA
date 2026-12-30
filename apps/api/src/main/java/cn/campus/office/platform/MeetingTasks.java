package cn.campus.office.platform;

import java.sql.*;
import java.time.*;
import java.util.*;
import com.fasterxml.jackson.annotation.JsonUnwrapped;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.AnnouncementRules.*;
import static cn.campus.office.platform.MinuteRules.*;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class MeetingTasks {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final WxInbox inbox;
    private final ObjectMapper json;

    MeetingTasks(OfficeStore store,WxInbox inbox,ObjectMapper json) {
        this.store=store; this.db=store.db; this.inbox=inbox; this.json=json;
    }

    record Minutes(String body,List<OfficeFiles.File> files,String publishedAt) {}
    record Extra(List<OfficeFiles.File> files,Minutes minutes,List<Row> tasks) {}
    record Row(long id,long meetingId,String meetingNo,String meetingTitle,String publisher,String title,
               long assigneeId,String assignee,String unitName,String due,int version,String state,boolean overdue,
               int remindCount,String lastRemindAt,boolean available,boolean todo,boolean mine,List<String> actions,
               String createdAt,String updatedAt) {}
    record Event(int version,String action,String actor,String assignee,String due,String note,
                 List<OfficeFiles.File> files,String createdAt) {}
    record Detail(@JsonUnwrapped Row row,List<Event> events) {}
    private record ItemView(Row row,int from,long publisherId) {}
    private static final String QUERY="""
        SELECT t.*,m.publisher_id,m.publisher_name,m.meeting_no,m.title AS subject,u.enabled,
            (SELECT GROUP_CONCAT(g.role_code) FROM campus_role_grant g
              WHERE g.school_id=u.school_id AND g.user_id=u.id AND g.unit_id=u.home_unit_id) AS roles
        FROM campus_meeting_task t JOIN campus_meeting m ON m.school_id=t.school_id AND m.id=t.meeting_id
        JOIN campus_user u ON u.school_id=t.school_id AND u.id=t.assignee_id WHERE t.school_id=1
        """;
    private static String scope(Account actor) {
        if(canManage(actor)) return " AND m.publisher_id=?";
        if(eligible(actor)) return " AND t.assignee_id=?";
        throw forbidden();
    }
    private static ItemView view(ResultSet r,boolean mine,LocalDate day) throws SQLException {
        var due=r.getObject("due_date",LocalDate.class);
        var state=r.getString("state");
        var last=r.getTimestamp("last_remind_at");
        boolean reminded=last!=null && !last.toInstant().atZone(ZONE).toLocalDate().isBefore(day);
        var grants=r.getString("roles");
        boolean active=eligible(r.getBoolean("enabled"),grants==null?List.of():List.of(grants.split(",")));
        boolean overdue=waiting(state) && due.isBefore(day);
        var row=new Row(r.getLong("id"),r.getLong("meeting_id"),r.getString("meeting_no"),r.getString("subject"),
            r.getString("publisher_name"),r.getString("title"),r.getLong("assignee_id"),r.getString("assignee_name"),
            r.getString("unit_name"),due.toString(),r.getInt("version_no"),state,overdue,r.getInt("remind_count"),
            last==null?null:last.toInstant().toString(),active,todo(mine,state,active,overdue),mine,
            actions(mine,state,active,reminded),r.getTimestamp("created_at").toInstant().toString(),
            r.getTimestamp("updated_at").toInstant().toString());
        return new ItemView(row,mine?r.getInt("assigned_version"):1,r.getLong("publisher_id"));
    }

    List<Row> list(Account actor,boolean desk) {
        if(desk && !eligible(actor) && !canManage(actor)) return List.of();
        return rows(actor,null,desk);
    }
    private List<Row> rows(Account actor,Long meeting,boolean desk) {
        var day=today();
        String filter=meeting==null?"":" AND t.meeting_id=?";
        if(desk) filter+=eligible(actor)?" AND t.state IN ('pending','returned')":" AND t.state<>'accepted'";
        return db.query(QUERY+scope(actor)+filter+" ORDER BY t.due_date,t.id DESC",
            (r,n)->view(r,eligible(actor),day).row,meeting==null?new Object[]{actor.id()}:new Object[]{actor.id(),meeting})
            .stream().filter(row->!desk || row.todo()).toList();
    }
    Extra extra(Account actor,long meeting) {
        var minutes=db.query("SELECT body,created_at FROM campus_meeting_minutes WHERE school_id=1 AND meeting_id=?",
            (r,n)->new Minutes(r.getString(1),OfficeFiles.MINUTES.list(store,meeting),r.getTimestamp(2).toInstant().toString()),
            meeting).stream().findFirst().orElse(null);
        return new Extra(OfficeFiles.MEETING.list(store,meeting),minutes,minutes==null?List.of():rows(actor,meeting,false));
    }
    private ItemView get(Account actor,long id) {
        return db.query(QUERY+scope(actor)+" AND t.id=?",(r,n)->view(r,eligible(actor),today()),actor.id(),id)
            .stream().findFirst().orElseThrow(OfficeError::forbidden);
    }
    Detail detail(Account actor,long id) {
        var task=get(actor,id);
        var proofs=OfficeFiles.proofs(store,id,task.from);
        var events=db.query("""
            SELECT version_no,action_code,actor_name,assignee_name,due_date,note,created_at FROM campus_meeting_event
            WHERE school_id=1 AND task_id=? AND version_no>=? ORDER BY version_no
            """,(r,n)->new Event(r.getInt(1),r.getString(2),r.getString(3),r.getString(4),r.getString(5),r.getString(6),
                proofs.getOrDefault(r.getInt(1),List.of()),r.getTimestamp(7).toInstant().toString()),id,task.from);
        return new Detail(task.row,events);
    }
    static boolean messageVisible(OfficeStore store,Account actor,long id,String key,boolean todo) {
        if(!eligible(actor) && !canManage(actor)) return false;
        return store.db.query(QUERY+scope(actor)+" AND t.id=?",(r,n)->{
            var task=view(r,eligible(actor),today());
            if(todo) return task.row.todo && key.equals("task-"+task.row.version);
            if(!key.matches("task-[0-9]{1,9}")) return false;
            int v=Integer.parseInt(key.substring(5));
            return v>=task.from && v<=task.row.version;
        },actor.id(),id).stream().findFirst().orElse(false);
    }

    private Account responsible(long id,LocalDate due) {
        if(due.isBefore(today())) throw invalid("落实期限不能早于今天");
        return store.accounts(id).stream().filter(AnnouncementRules::eligible).findFirst()
            .orElseThrow(()->invalid("请从在职校内人员中选择责任人"));
    }
    private boolean replay(byte[] hash,String sql,Object... args) {
        var prior=db.queryForList(sql,byte[].class,args);
        if(prior.isEmpty()) return false;
        if(!Arrays.equals(hash,prior.getFirst())) throw conflict("同一请求号已用于其他内容，请刷新核对");
        return true;
    }

    void publish(Account actor,long meeting,Map<String,Object> input,boolean publish) {
        manager(actor);
        var batch=Batch.parse(input,publish);
        var start=db.query("""
            SELECT start_at FROM campus_meeting WHERE school_id=1 AND id=? AND publisher_id=? FOR UPDATE
            """,(r,n)->r.getObject(1,LocalDateTime.class),meeting,actor.id()).stream().findFirst().orElseThrow(OfficeError::forbidden);
        var hash=OfficeStore.digest(json.writeValueAsBytes(batch));
        if(replay(hash,"SELECT request_hash FROM campus_minute_request WHERE school_id=1 AND meeting_id=? AND request_id=?",
                meeting,batch.requestId())) return;
        boolean exists=store.count("SELECT COUNT(*) FROM campus_meeting_minutes WHERE school_id=1 AND meeting_id=?",meeting)>0;
        if(publish && start.isAfter(MeetingWindow.now())) throw conflict("会议开始后才能发布纪要");
        if(publish==exists) throw conflict(publish?"纪要已发布，可继续追加事项":"请先发布会议纪要");
        if(publish) {
            db.update("INSERT INTO campus_meeting_minutes(school_id,meeting_id,body) VALUES(1,?,?)",meeting,batch.body());
            OfficeFiles.MINUTES.bind(store,actor.id(),meeting,null,batch.files());
            var users=db.queryForList("SELECT user_id FROM campus_meeting_attendee WHERE school_id=1 AND meeting_id=?",
                Long.class,meeting);
            inbox.addAll(users,"meeting",meeting,"minutes","progress","会议纪要已发布","请查看会议纪要和相关材料");
        }
        db.update("INSERT INTO campus_minute_request(school_id,meeting_id,request_id,request_hash) VALUES(1,?,?,?)",
            meeting,batch.requestId(),hash);
        for(var item:batch.tasks()) {
            var target=responsible(item.assigneeId(),item.due());
            db.update("""
                INSERT INTO campus_meeting_task(school_id,meeting_id,title,assignee_id,assignee_name,unit_name,due_date)
                VALUES(1,?,?,?,?,?,?)
                """,meeting,item.title(),target.id(),target.name(),target.unitName(),item.due());
            long id=store.insertedId();
            event(id,1,actor,null,null,"assign","",target.name(),item.due().toString());
            notifyTodo(target.id(),id,1,"收到会议任务");
        }
        store.audit(actor.id(),publish?"meeting_minutes":"meeting_append",meeting);
    }

    private void event(long id,int version,Account actor,String requestId,byte[] hash,String action,String note,
                       String assignee,String due) {
        db.update("""
            INSERT INTO campus_meeting_event(school_id,task_id,version_no,actor_id,actor_name,request_id,request_hash,
              action_code,note,assignee_name,due_date) VALUES(1,?,?,?,?,?,?,?,?,?,?)
            """,id,version,actor==null?null:actor.id(),actor==null?"系统":actor.name(),requestId,hash,action,note,assignee,due);
    }
    private void notifyTodo(long user,long id,int version,String title) {
        inbox.add(user,"followup",id,"task-"+version,"todo",title,"请查看会议事项并按期办理");
    }
    private void remind(ItemView task,boolean automatic) {
        var row=task.row;
        db.update("""
            UPDATE campus_meeting_task SET version_no=version_no+1,remind_count=remind_count+1,
              last_remind_at=CURRENT_TIMESTAMP(3),auto_sent=(auto_sent OR ?) WHERE school_id=1 AND id=?
            """,automatic,row.id);
        if(row.available) notifyTodo(row.assigneeId,row.id,row.version+1,automatic?"会议任务已逾期":"会议任务催办");
        if(automatic) notifyTodo(task.publisherId,row.id,row.version+1,"会议事项待督办");
    }
    Detail decide(Account actor,long id,Map<String,Object> input) {
        var decision=Decision.parse(input);
        if(db.queryForList("SELECT id FROM campus_meeting_task WHERE school_id=1 AND id=? FOR UPDATE",Long.class,id)
            .isEmpty()) throw forbidden();
        var task=get(actor,id);
        var row=task.row;
        var action=decision.action();
        if(row.mine!=action.equals("feedback")) throw forbidden();
        var hash=OfficeStore.digest(json.writeValueAsBytes(decision));
        if(replay(hash,"SELECT request_hash FROM campus_meeting_event WHERE school_id=1 AND task_id=? AND actor_id=? AND request_id=?",
                id,actor.id(),decision.requestId())) return detail(actor,id);
        if(row.version!=decision.version()) throw conflict("任务已更新，请刷新后核对");
        if(!row.actions.contains(action)) {
            if(action.equals("remind") && waiting(row.state) && row.available) throw conflict("今天已催办，请勿重复提醒");
            throw conflict("当前状态不能执行此操作，请刷新核对");
        }
        int version=row.version+1;
        String assignee=row.assignee;
        String due=row.due;
        switch(action) {
            case "remind" -> remind(task,false);
            case "reassign" -> {
                var target=responsible(decision.assigneeId(),decision.due());
                if(target.id()==row.assigneeId) throw invalid("请另选责任人");
                assignee=target.name();
                due=decision.due().toString();
                db.update("""
                    UPDATE campus_meeting_task SET assignee_id=?,assignee_name=?,unit_name=?,due_date=?,state='pending',
                      version_no=?,assigned_version=?,remind_count=0,last_remind_at=NULL,auto_sent=FALSE WHERE school_id=1 AND id=?
                    """,target.id(),assignee,target.unitName(),due,version,version,id);
                notifyTodo(target.id(),id,version,"收到改派的会议任务");
            }
            case "feedback" -> {
                db.update("UPDATE campus_meeting_task SET state='submitted',version_no=? WHERE school_id=1 AND id=?",version,id);
                notifyTodo(task.publisherId,id,version,"会议反馈待验收");
            }
            case "return" -> {
                db.update("UPDATE campus_meeting_task SET state='returned',version_no=?,auto_sent=FALSE WHERE school_id=1 AND id=?",version,id);
                notifyTodo(row.assigneeId,id,version,"请补充会议任务反馈");
            }
            case "accept" -> {
                db.update("UPDATE campus_meeting_task SET state='accepted',version_no=? WHERE school_id=1 AND id=?",version,id);
                inbox.add(row.assigneeId,"followup",id,"task-"+version,"progress","会议任务已验收","请查看验收结果");
            }
            default -> throw invalid("请核对办理方式");
        }
        event(id,version,actor,decision.requestId(),hash,action,decision.note(),assignee,due);
        OfficeFiles.FEEDBACK.bind(store,actor.id(),id,version,decision.files());
        store.audit(actor.id(),"meeting_"+action,id);
        return detail(actor,id);
    }

    // One automatic nudge per overdue round. A manual nudge also consumes that day's allowance.
    @Scheduled(initialDelay=10000,fixedDelayString="${CAMPUS_MEETING_SCAN_MS:60000}")
    @Transactional(isolation=Isolation.READ_COMMITTED)
    public void scan() {
        var day=today();
        var midnight=Timestamp.from(day.atStartOfDay(ZONE).toInstant());
        var ids=db.queryForList("""
            SELECT id FROM campus_meeting_task WHERE school_id=1 AND auto_sent=FALSE AND state IN ('pending','returned')
              AND due_date<? AND (last_remind_at IS NULL OR last_remind_at<?)
            ORDER BY due_date,id LIMIT 50 FOR UPDATE SKIP LOCKED
            """,Long.class,day,midnight);
        for(long id:ids) {
            var task=db.query(QUERY+" AND t.id=?",(r,n)->view(r,false,day),id).getFirst();
            var row=task.row;
            remind(task,true);
            event(id,row.version+1,null,null,null,"auto","逾期未反馈，已提醒督办",row.assignee,row.due);
        }
    }
}
