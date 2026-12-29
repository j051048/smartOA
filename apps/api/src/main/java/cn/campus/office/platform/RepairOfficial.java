package cn.campus.office.platform;

import java.time.Instant;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.RepairFlow.Role;
import cn.campus.office.platform.RepairOrders.Job;

/** Independent outbox for official account notices. The campus inbox remains authoritative. */
@Service @Profile("local")
class RepairOfficial {
    private final OfficeStore store;
    private final RepairProviders providers;
    private final RepairOfficialGateway gateway;
    private final NamedParameterJdbcTemplate named;

    RepairOfficial(OfficeStore store,RepairProviders providers,RepairOfficialGateway gateway) {
        this.store=store; this.providers=providers; this.gateway=gateway;
        this.named=new NamedParameterJdbcTemplate(store.db);
    }

    record Delivery(String state,String reason,int attempts,String updatedAt) {
        static Delivery none() { return new Delivery("none","",0,null); }
    }
    private record Task(long id,long user,long repair,int assignment,int version,String key,
                        long binding,String template,int attempts,Instant created) {}

    static void revoke(OfficeStore store,long user) {
        store.db.update("DELETE FROM campus_official_oauth WHERE school_id=1 AND user_id=?",user);
        store.db.update("DELETE FROM campus_official_binding WHERE school_id=1 AND user_id=?",user);
        store.db.update("""
            UPDATE campus_official_delivery SET delivery='skipped',last_error='withdrawn'
            WHERE school_id=1 AND recipient_id=? AND delivery IN ('queued','retry')
            """,user);
    }

    boolean bound(long user) {
        if(!gateway.enabled() || !store.user(user).has("vendor")) return false;
        long version=providers.activeVersion(user);
        return version>0 && store.count("""
            SELECT COUNT(*) FROM campus_official_binding WHERE school_id=1 AND user_id=? AND provider_version=? AND app_id=?
            """,user,version,gateway.appId())==1;
    }

    boolean canOpen(long user,long repair,int assignment) {
        if(assignment<=0 || !bound(user)) return false;
        return store.count("""
            SELECT EXISTS(SELECT 1 FROM campus_official_delivery d
              JOIN campus_repair r ON r.school_id=d.school_id AND r.id=d.repair_id
                AND r.provider_id=d.recipient_id AND r.assigned_at_version=d.assignment
              JOIN campus_official_binding b ON b.school_id=d.school_id AND b.user_id=d.recipient_id
                AND b.id=d.binding_id AND b.provider_version=r.provider_binding_version
              WHERE d.school_id=1 AND d.recipient_id=? AND d.repair_id=? AND d.assignment=? AND b.app_id=?)
            """,user,repair,assignment,gateway.appId())>0;
    }

    // Called in the same transaction as WxInbox.add. Never consume a mini-program subscription here.
    void enqueue(long repair,String eventKey) {
        Job job=RepairOrders.find(store.db,providers,repair,false).orElse(null);
        if(job==null || job.provider()==null || !job.flow().todo(Role.WORKER)) return;
        var worker=store.user(job.provider());
        if(!worker.has("vendor") || !WxEvents.repairVisible(job,worker,eventKey,true)) return;
        boolean configured=gateway.enabled();
        store.db.update("""
            INSERT INTO campus_official_delivery
              (school_id,recipient_id,repair_id,assignment,repair_version,event_key,binding_id,template_id,delivery,last_error)
            SELECT 1,r.provider_id,r.id,r.assigned_at_version,r.version_no,?,b.id,?,
                   IF(b.id IS NULL,'inbox','queued'),IF(b.id IS NULL,?,NULL)
            FROM campus_repair r
            LEFT JOIN campus_official_binding b ON b.school_id=r.school_id AND b.user_id=r.provider_id
                 AND b.provider_version=r.provider_binding_version AND b.app_id=? AND ?
            WHERE r.school_id=1 AND r.id=? AND r.version_no=?
            ON DUPLICATE KEY UPDATE id=campus_official_delivery.id
            """,eventKey,configured?gateway.template():null,configured?"unbound":"config",gateway.appId(),configured,
                repair,job.version());
    }

    Map<Long,Delivery> latest(Collection<Long> ids) {
        var result=new HashMap<Long,Delivery>();
        if(!ids.isEmpty()) named.query("""
            SELECT d.* FROM campus_repair r
            JOIN campus_official_delivery d ON d.school_id=r.school_id AND d.id=(
                SELECT MAX(m.id) FROM campus_official_delivery m
                WHERE m.school_id=r.school_id AND m.repair_id=r.id AND m.assignment=r.assigned_at_version
                  AND m.recipient_id=r.provider_id AND m.repair_version=r.version_no)
            WHERE r.school_id=1 AND r.id IN (:ids)
            """,Map.of("ids",ids),rs->{
                String state=rs.getString("delivery");
                result.put(rs.getLong("repair_id"),new Delivery(state,reason(state,rs.getString("last_error")),
                    rs.getInt("attempts"),rs.getTimestamp("updated_at").toInstant().toString()));
            });
        return result;
    }
    Delivery latest(long id) { return latest(List.of(id)).getOrDefault(id,Delivery.none()); }

    static String reason(String state,String error) {
        return switch(state) {
            case "inbox" -> "config".equals(error)?"服务号未配置，已转站内":"外协未绑定服务号，已转站内";
            case "unknown" -> "服务号受理结果不明，请人工核实";
            case "denied" -> "未关注或拒收服务号消息，请联系维修人员";
            case "failed" -> "服务号发送失败，请核实配置或联系维修人员";
            case "skipped" -> "工单或授权已变更，停止发送";
            case "retry" -> "微信暂不可用，等待重试";
            default -> "";
        };
    }

    static String state(WxGateway.Outcome outcome,int attempts) {
        return switch(outcome) {
            case SENT -> "sent";
            case DENIED -> "denied";
            case UNKNOWN -> "unknown";
            case STOPPED -> "skipped";
            case FAILED -> "failed";
            case RETRY -> attempts<2?"retry":"failed";
        };
    }

    // Resolve after stable-token refresh, immediately before the send. The original assignment,
    // authorized account, version, live contract and pending worker action must still match.
    private String target(Task task) {
        if(!gateway.enabled() || !gateway.template().equals(task.template)) return null;
        var job=RepairOrders.find(store.db,providers,task.repair,false).orElse(null);
        if(job==null || job.since()!=task.assignment || job.version()!=task.version
            || !Objects.equals(job.provider(),task.user) || !job.flow().todo(Role.WORKER)) return null;
        var actor=store.user(task.user);
        if(!actor.enabled() || !actor.has("vendor") || !WxEvents.repairVisible(job,actor,task.key,true)) return null;
        return store.db.query("""
            SELECT b.open_id FROM campus_official_binding b JOIN campus_repair r
              ON r.school_id=b.school_id AND r.provider_id=b.user_id AND r.provider_binding_version=b.provider_version
            WHERE b.school_id=1 AND b.user_id=? AND b.id=? AND b.app_id=?
              AND r.id=? AND r.assigned_at_version=? AND r.version_no=?
            """,(r,n)->r.getString(1),task.user,task.binding,gateway.appId(),task.repair,task.assignment,task.version)
            .stream().findFirst().orElse(null);
    }

    @Scheduled(initialDelay=15000,fixedDelay=60000)
    void expire() {
        store.db.update("DELETE FROM campus_official_oauth WHERE expires_at<=UTC_TIMESTAMP(3)");
        store.db.update("""
            UPDATE campus_official_delivery SET delivery='unknown',last_error='interrupted'
            WHERE delivery='sending' AND attempted_at<UTC_TIMESTAMP(3)-INTERVAL 2 MINUTE
            """);
    }

    @Scheduled(initialDelay=1600,fixedDelay=1000)
    void poll() {
        var tasks=store.db.query("""
            SELECT * FROM campus_official_delivery WHERE school_id=1
              AND delivery IN ('queued','retry') AND next_at<=UTC_TIMESTAMP(3) ORDER BY next_at,id LIMIT 20
            """,(r,n)->new Task(r.getLong("id"),r.getLong("recipient_id"),r.getLong("repair_id"),
                r.getInt("assignment"),r.getInt("repair_version"),r.getString("event_key"),r.getLong("binding_id"),
                r.getString("template_id"),r.getInt("attempts"),r.getTimestamp("created_at").toInstant()));
        for(Task task:tasks) {
            // Autocommit before any outbound call. A lost response is never automatically replayed.
            if(store.db.update("""
                UPDATE campus_official_delivery SET delivery='sending',attempts=attempts+1,attempted_at=UTC_TIMESTAMP(3)
                WHERE id=? AND delivery IN ('queued','retry') AND attempts=? AND next_at<=UTC_TIMESTAMP(3)
                """,task.id,task.attempts)!=1) continue;
            String title=task.key.contains("-remind-")?"维修催办":task.version==task.assignment?"维修派单":"维修待办";
            var result=target(task)==null?new WxGateway.Result(WxGateway.Outcome.STOPPED,"withdrawn")
                :gateway.send(()->target(task),task.repair,task.assignment,title,task.created);
            String delivery=state(result.outcome(),task.attempts);
            store.db.update("""
                UPDATE campus_official_delivery SET delivery=?,last_error=?,next_at=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP(3))
                WHERE id=? AND delivery='sending' AND attempts=?
                """,delivery,result.reason(),task.attempts==0?2:15,task.id,task.attempts+1);
        }
    }
}
