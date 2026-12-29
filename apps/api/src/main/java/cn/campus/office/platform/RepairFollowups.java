package cn.campus.office.platform;

import java.sql.*;
import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.RepairFlow.Role;
import cn.campus.office.platform.RepairOrders.Job;
import static cn.campus.office.platform.OfficeError.*;

/** One clock per actionable stage. Neither progress notes nor reminders restart it. */
@Service @Profile("local")
class RepairFollowups {
    private final OfficeStore store;
    private final RepairProviders providers;
    private final RepairOfficial official;
    private final WxEvents wx;
    private final TransactionTemplate tx;
    private final Duration limit;
    private final NamedParameterJdbcTemplate named;

    RepairFollowups(OfficeStore store,RepairProviders providers,RepairOfficial official,WxEvents wx,
                    TransactionTemplate tx,Environment env) {
        this.store=store; this.providers=providers; this.official=official; this.wx=wx; this.tx=tx;
        this.named=new NamedParameterJdbcTemplate(store.db);
        this.limit=timeout(env);
    }

    static Duration timeout(Environment env) {
        int hours=env.getProperty("campus.repair.timeout-hours",Integer.class,24);
        if(hours<1 || hours>720) throw new IllegalArgumentException("维修提醒时限须在 1 至 720 小时内");
        if(env.getProperty("spring.datasource.url","").startsWith("jdbc:mysql://127.0.0.1:13316/campus_office?")) {
            int seconds=env.getProperty("campus.repair.test-seconds",Integer.class,0);
            if(seconds>0) return Duration.ofSeconds(seconds);
        }
        return Duration.ofHours(hours);
    }

    record Status(String dueAt,String lastAt,int count,boolean canRemind,boolean declined,boolean needsReassign,
                  String delivery,String reason) {
        static Status empty() { return new Status("","",0,false,false,false,"none",""); }
        boolean overdue(Instant now) { return !dueAt.isEmpty() && !now.isBefore(Instant.parse(dueAt)); }
        boolean deliveryFailed() { return Set.of("failed","denied","unknown").contains(delivery); }
    }
    record Reminder(int version,String stage,String actor,boolean automatic,String createdAt) {}
    record Timing(int stageVersion,Instant start,boolean declined,Instant manual,Instant automatic) {
        String last() {
            if(manual==null) return automatic==null?"":automatic.toString();
            return (automatic==null || manual.isAfter(automatic)?manual:automatic).toString();
        }
    }
    // The stage already exists as an immutable event, including pre-upgrade jobs.
    private static final String CLOCK="""
        SELECT r.id,s.version_no AS stage_version,s.action_code,s.created_at,
               m.created_at AS manual_at,a.created_at AS automatic_at
        FROM campus_repair r
        JOIN campus_repair_event s ON s.school_id=r.school_id AND s.repair_id=r.id
            AND s.version_no=(SELECT MAX(e.version_no) FROM campus_repair_event e
                WHERE e.school_id=r.school_id AND e.repair_id=r.id AND e.action_code<>'progress')
        LEFT JOIN campus_repair_reminder m ON m.school_id=r.school_id AND m.repair_id=r.id
            AND m.stage_version=s.version_no AND m.automatic=0
        LEFT JOIN campus_repair_reminder a ON a.school_id=r.school_id AND a.repair_id=r.id
            AND a.stage_version=s.version_no AND a.automatic=1
        WHERE r.school_id=1 AND r.state IN ('new','assigned','checking','pricing','returned','working','accepting')
        """;

    private static Timing read(ResultSet r) throws SQLException {
        Timestamp m=r.getTimestamp("manual_at"),a=r.getTimestamp("automatic_at");
        return new Timing(r.getInt("stage_version"),r.getTimestamp("created_at").toInstant(),
            "decline".equals(r.getString("action_code")),m==null?null:m.toInstant(),a==null?null:a.toInstant());
    }

    static Long recipient(Job j) {
        if(j.flow().todo(Role.WORKER)) return j.provider();
        if(j.flow().todo(Role.HEAD) && j.reviewer()>0) return j.reviewer();
        if("accepting".equals(j.flow().state())) return j.owner();
        return null;
    }
    static Status status(Job job,Timing t,boolean admin,Duration limit,RepairOfficial.Delivery d) {
        String delivery=admin?d.state():"none",reason=admin?Objects.toString(d.reason(),""):"";
        boolean invalid=admin && job.provider()!=null && !job.flow().assigned() && job.flow().actions(Role.DISPATCH).contains("assign");
        if(t==null) return new Status("","",0,false,false,invalid,delivery,reason);
        return new Status(t.start.plus(limit).toString(),t.last(),(t.manual==null?0:1)+(t.automatic==null?0:1),
            admin && recipient(job)!=null && t.manual==null,admin && t.declined,invalid,delivery,reason);
    }
    Map<Long,Status> summaries(Collection<Job> jobs,boolean admin) {
        if(jobs.isEmpty()) return Map.of();
        var ids=jobs.stream().map(Job::id).toList();
        var times=new HashMap<Long,Timing>();
        named.query(CLOCK+" AND r.id IN (:ids)",Map.of("ids",ids),r->{ times.put(r.getLong("id"),read(r)); });
        var delivery=admin?official.latest(ids):Map.<Long,RepairOfficial.Delivery>of();
        var result=new HashMap<Long,Status>();
        for(var j:jobs) result.put(j.id(),status(j,times.get(j.id()),admin,limit,
            delivery.getOrDefault(j.id(),RepairOfficial.Delivery.none())));
        return result;
    }

    List<Reminder> history(Job job,Account user,Role role) {
        return store.db.query("""
            SELECT version_no,stage,actor_name,automatic,created_at FROM campus_repair_reminder
            WHERE school_id=1 AND repair_id=? AND (? OR (recipient_id=? AND version_no>=?))
            ORDER BY created_at,stage_version,automatic
            """,(r,n)->new Reminder(r.getInt(1),r.getString(2),r.getString(3),r.getBoolean(4),
                r.getTimestamp(5).toInstant().toString()),job.id(),role==Role.DISPATCH,user.id(),
                role==Role.WORKER?job.since():1);
    }

    // The caller holds the current repair row lock. The unique key additionally
    // prevents two timer instances or a repeated click from adding another alert.
    void send(Job job,Account actor) {
        boolean automatic=actor==null;
        var timing=store.db.query(CLOCK+" AND r.id=?",(r,n)->read(r),job.id()).stream().findFirst().orElse(null);
        if(automatic && (timing==null || timing.automatic!=null || timing.start.plus(limit).isAfter(Instant.now()))) return;
        Long target=recipient(job);
        if(target!=null) {
            var account=store.user(target);
            var role=job.role(account);
            if(!account.enabled() || role==null || !job.flow().todo(role)) target=null;
        }
        if(!automatic) {
            if(timing==null || target==null) throw conflict("当前没有可催办的处理人，请核对人员或改派");
            if(timing.manual!=null) throw conflict("当前环节已手动催办，请勿重复发送");
        }
        store.db.update("""
            INSERT INTO campus_repair_reminder(school_id,repair_id,stage_version,version_no,stage,automatic,
                recipient_id,actor_id,actor_name) VALUES (1,?,?,?,?,?,?,?,?)
            """,job.id(),timing.stageVersion,job.version(),job.flow().state(),automatic,target,
            automatic?null:actor.id(),automatic?"系统":actor.name());
        if(!automatic) store.audit(actor.id(),"repair_remind",job.id());
        wx.repairReminder(job,target,automatic);
    }

    @Scheduled(initialDelay=2000,fixedDelayString="${campus.repair.scan-ms:60000}")
    void poll() {
        alertDispatchers();
        var candidates=store.db.query(CLOCK+"""
            AND a.repair_id IS NULL AND s.created_at<=?
            ORDER BY s.created_at,r.id LIMIT 50
            """,(r,n)->r.getLong("id"),Timestamp.from(Instant.now().minus(limit)));
        for(long id:candidates) tx.executeWithoutResult(status->{
            store.db.queryForObject("SELECT id FROM campus_school WHERE id=1 FOR SHARE",Long.class);
            RepairOrders.find(store.db,providers,id,true).ifPresent(job->send(job,null));
        });
    }

    // Include interrupted attempts marked unknown by the sender's recovery sweep.
    // The dispatch alert has its own inbox key and never queues another vendor send.
    private void alertDispatchers() {
        record Failed(long delivery,long repair,int version) {}
        var failed=store.db.query("""
            SELECT d.id,d.repair_id,d.repair_version FROM campus_official_delivery d
            JOIN campus_repair r ON r.school_id=d.school_id AND r.id=d.repair_id
              AND r.provider_id=d.recipient_id AND r.assigned_at_version=d.assignment AND r.version_no=d.repair_version
            WHERE d.school_id=1 AND d.delivery IN ('denied','unknown','failed')
              AND NOT EXISTS(SELECT 1 FROM campus_official_delivery n WHERE n.school_id=d.school_id
                AND n.repair_id=d.repair_id AND n.assignment=d.assignment AND n.id>d.id)
              AND NOT EXISTS(SELECT 1 FROM campus_wx_message m WHERE m.school_id=d.school_id
                AND m.module='repair' AND m.object_id=d.repair_id AND m.event_key=CONCAT('DISPATCH-0-',d.repair_version,'-delivery-',d.id))
            ORDER BY d.id LIMIT 50
            """,(rs,n)->new Failed(rs.getLong(1),rs.getLong(2),rs.getInt(3)));
        for(var f:failed) tx.executeWithoutResult(status->{
            store.db.queryForObject("SELECT id FROM campus_school WHERE id=1 FOR SHARE",Long.class);
            var job=RepairOrders.find(store.db,providers,f.repair,true).orElse(null);
            if(job!=null && job.version()==f.version) wx.repairDeliveryIssue(job,f.delivery);
        });
    }
}
