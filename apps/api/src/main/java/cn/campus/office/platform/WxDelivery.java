package cn.campus.office.platform;

import java.time.Instant;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/** Commit a single attempt before I/O. Never replay an unconfirmed submission. */
@Service @Profile("local")
class WxDelivery {
    private final OfficeStore store;
    private final WxGateway gateway;
    private final WxEvents events;
    private final TransactionTemplate tx;

    WxDelivery(OfficeStore store,WxGateway gateway,WxEvents events,TransactionTemplate tx) {
        this.store=store; this.gateway=gateway; this.events=events; this.tx=tx;
    }

    private record Task(long id,long binding,long user,String kind,int attempts,String module,long objectId,
                        String eventKey,String title,String summary,Instant created,String template) {}
    @Scheduled(initialDelay=1500,fixedDelay=1000)
    void poll() {
        store.db.update("""
            UPDATE campus_wx_message SET delivery='unknown',last_error='interrupted'
            WHERE delivery='sending' AND attempted_at<UTC_TIMESTAMP(3)-INTERVAL 2 MINUTE
            """);
        var tasks=store.db.query("""
            SELECT * FROM campus_wx_message WHERE school_id=1
              AND delivery IN ('queued','retry') AND next_at<=UTC_TIMESTAMP(3) ORDER BY next_at,id LIMIT 30
            """,(r,n)->new Task(r.getLong("id"),r.getLong("binding_id"),r.getLong("recipient_id"),
                r.getString("kind"),r.getInt("attempts"),r.getString("module"),r.getLong("object_id"),
                r.getString("event_key"),r.getString("title"),r.getString("summary"),
                r.getTimestamp("created_at").toInstant(),r.getString("template_id")));
        for(var task:tasks) {
            if(!Boolean.TRUE.equals(tx.execute(status->claim(task)))) continue;
            var result=gateway.send(()->target(task),task.kind,task.id,task.title,task.summary,task.created);
            tx.executeWithoutResult(status->complete(task,result));
        }
    }

    private boolean deliverable(Task task) {
        if(!events.visible(store.user(task.user),task.module,task.objectId,task.eventKey,task.kind)) return false;
        // Keep previous results in the inbox, but only push the most recent payment outcome.
        return !task.eventKey.startsWith("pay-result-") || store.count("""
            SELECT COUNT(*) FROM campus_wx_message
            WHERE school_id=1 AND recipient_id=? AND module='claim' AND object_id=?
              AND event_key LIKE 'pay-result-%' AND id>?
            """,task.user,task.objectId,task.id)==0;
    }

    private String target(Task task) {
        // Credentials may have been withdrawn during access token refresh.
        if((task.eventKey.startsWith("pay-") || "repair".equals(task.module) || "food".equals(task.module) || "meal".equals(task.module) || "purchase".equals(task.module) || "travel".equals(task.module) || "followup".equals(task.module))
            && !deliverable(task)) return null;
        return store.db.query("""
            SELECT b.open_id FROM campus_wx_binding b JOIN campus_wx_message m ON m.binding_id=b.id
            WHERE m.id=? AND m.delivery='sending' AND m.read_at IS NULL
              AND (m.last_error IS NULL OR m.last_error<>'withdrawn')
            """,(r,n)->r.getString(1),task.id).stream().findFirst().orElse(null);
    }

    private boolean claim(Task task) {
        // Same lock order as preferences and unbind. A retry reuses its reserved grant.
        var identities=store.db.queryForList("""
            SELECT id FROM campus_wx_binding WHERE id=? AND school_id=1 AND user_id=? AND app_id=? FOR UPDATE
            """,Long.class,task.binding,task.user,gateway.appId());
        if(store.db.queryForList("""
            SELECT id FROM campus_wx_message WHERE id=? AND delivery IN ('queued','retry')
              AND attempts=? AND next_at<=UTC_TIMESTAMP(3) AND read_at IS NULL FOR UPDATE SKIP LOCKED
            """,Long.class,task.id,task.attempts).isEmpty()) return false;
        if(identities.isEmpty() || !task.template.equals(gateway.template(task.kind))
            || !deliverable(task)) {
            skip(task,"ineligible");
            return false;
        }
        int active=store.db.update("""
            UPDATE campus_wx_subscription SET remaining=remaining-?
            WHERE binding_id=? AND kind=? AND template_id=? AND decision='accept' AND remaining>=?
            """,task.attempts==0?1:0,task.binding,task.kind,task.template,task.attempts==0?1:0);
        if(active==0) {
            skip(task,"no_grant");
            return false;
        }
        store.db.update("""
            UPDATE campus_wx_message SET attempts=attempts+1,delivery='sending',attempted_at=UTC_TIMESTAMP(3)
            WHERE id=?
            """,task.id);
        return true;
    }

    private void skip(Task task,String reason) {
        store.db.update("UPDATE campus_wx_message SET delivery='skipped',last_error=? WHERE id=?",reason,task.id);
    }

    private void complete(Task task,WxGateway.Result result) {
        String state=switch(result.outcome()) {
            case SENT -> "sent";
            case UNKNOWN -> "unknown";
            case STOPPED -> "skipped";
            case DENIED,FAILED -> "failed";
            case RETRY -> task.attempts<2?"retry":"failed";
        };
        if(result.outcome()==WxGateway.Outcome.DENIED) {
            store.db.queryForList("SELECT id FROM campus_wx_binding WHERE id=? FOR UPDATE",Long.class,task.binding);
            store.db.update("""
                UPDATE campus_wx_subscription s JOIN campus_wx_message m ON m.id=?
                SET s.remaining=0,s.decision='reject',s.updated_at=UTC_TIMESTAMP(3)
                WHERE s.binding_id=? AND s.kind=? AND s.template_id=? AND s.updated_at<=m.attempted_at
                """,task.id,task.binding,task.kind,task.template);
        }
        store.db.update("""
            UPDATE campus_wx_message SET delivery=IF(?='retry' AND (read_at IS NOT NULL OR last_error='withdrawn'),'skipped',?),
              sent_at=IF(?='sent',UTC_TIMESTAMP(3),NULL),next_at=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP(3)),last_error=?
            WHERE id=? AND delivery='sending' AND attempts=?
            """,state,state,state,task.attempts==0?2:15,result.reason(),task.id,task.attempts+1);
    }
}
