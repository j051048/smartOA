package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;

/** Transactional outbox shared by all workflows. No outbound I/O here. */
@Service @Profile("local")
class WxInbox {
    private final OfficeStore store;
    private final WxGateway gateway;
    WxInbox(OfficeStore store,WxGateway gateway) { this.store=store; this.gateway=gateway; }

    void add(long recipient,String module,long objectId,String key,String kind,String title,String summary) {
        addAll(List.of(recipient),module,objectId,key,kind,title,summary);
    }

    void addAll(Collection<Long> recipients,String module,long objectId,String key,String kind,String title,String summary) {
        if(recipients.isEmpty()) return;
        // Only subscriptions already present at event creation are candidates.
        // Competing messages consume available grants under lock in WxDelivery.
        store.db.update("""
            INSERT INTO campus_wx_message
              (school_id,recipient_id,module,object_id,event_key,kind,title,summary,binding_id,template_id,delivery)
            SELECT 1,r.uid,?,?,?,?,?,?,s.binding_id,s.template_id,IF(s.binding_id IS NULL,'inbox','queued')
            FROM JSON_TABLE(?, '$[*]' COLUMNS(uid BIGINT PATH '$')) r
            LEFT JOIN campus_wx_binding b ON b.school_id=1 AND b.user_id=r.uid AND b.app_id=?
            LEFT JOIN campus_wx_subscription s ON s.binding_id=b.id AND s.kind=? AND s.template_id=?
              AND s.decision='accept' AND s.remaining>0
            WHERE r.uid>0
            ON DUPLICATE KEY UPDATE id=campus_wx_message.id
            """,module,objectId,key,kind,title,summary,new ArrayList<>(recipients).toString(),
            gateway.appId(),kind,gateway.template(kind));
    }

    static void stop(OfficeStore store,long binding,String kind) {
        store.db.update("""
            UPDATE campus_wx_message SET delivery=IF(delivery='sending','sending','skipped'),last_error='withdrawn'
            WHERE binding_id=? AND kind=? AND delivery IN ('queued','retry','sending')
            """,binding,kind);
    }

    static boolean revoke(OfficeStore store,long actor,long user) {
        var bindings=store.db.queryForList("""
            SELECT id FROM campus_wx_binding WHERE school_id=1 AND user_id=? FOR UPDATE
            """,Long.class,user);
        if(bindings.isEmpty()) return false;
        long binding=bindings.getFirst();
        for(String kind:WxGateway.KINDS) stop(store,binding,kind);
        store.db.update("DELETE FROM campus_wx_binding WHERE id=?",binding);
        store.audit(actor,"wx_unbind",user);
        return true;
    }
}
