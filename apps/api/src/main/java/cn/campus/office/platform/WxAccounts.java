package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class WxAccounts {
    private final OfficeStore store;
    private final CampusSessions sessions;
    private final WxGateway gateway;

    WxAccounts(OfficeStore store,CampusSessions sessions,WxGateway gateway) {
        this.store=store; this.sessions=sessions; this.gateway=gateway;
    }
    private record Binding(long id,String appId,String openId,String created) {}
    record Subscription(String kind,int remaining,String decision,String updatedAt) {}
    record Status(boolean enabled,List<WxGateway.Template> templates,boolean bound,String boundAt,
                  List<Subscription> subscriptions) {}

    private Binding binding(long user,boolean lock) {
        return store.db.query("""
            SELECT id,app_id,open_id,created_at FROM campus_wx_binding WHERE school_id=1 AND user_id=?
            """+(lock?" FOR UPDATE":""),(r,n)->new Binding(r.getLong(1),r.getString(2),r.getString(3),
            r.getTimestamp(4).toInstant().toString()),user).stream().findFirst().orElse(null);
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Status status(long user) {
        var current=binding(user,false);
        var config=gateway.config();
        var preferences=new HashMap<String,Subscription>();
        if(current!=null && current.appId.equals(gateway.appId())) {
            store.db.query("SELECT * FROM campus_wx_subscription WHERE binding_id=?",(r,n)->{
                String kind=r.getString("kind");
                if(r.getString("template_id").equals(gateway.template(kind)))
                    preferences.put(kind,new Subscription(kind,r.getInt("remaining"),r.getString("decision"),
                        r.getTimestamp("updated_at").toInstant().toString()));
                return kind;
            },current.id);
        }
        return new Status(config.enabled(),config.templates(),current!=null,current==null?null:current.created,
            WxGateway.KINDS.stream().map(k->preferences.getOrDefault(k,new Subscription(k,0,"none",null))).toList());
    }

    @Transactional
    public Object login(String openId) {
        store.db.queryForObject("SELECT id FROM campus_school WHERE id=1 FOR SHARE",Long.class);
        var rows=store.db.query("""
            SELECT b.user_id,c.locked_until>UTC_TIMESTAMP(3) FROM campus_wx_binding b
            JOIN campus_credential c ON c.school_id=b.school_id AND c.user_id=b.user_id
            WHERE b.school_id=1 AND b.app_id=? AND b.open_id=? FOR UPDATE
            """,(r,n)->{
                if(r.getBoolean(2)) throw new OfficeError(429,"账号暂时锁定，请稍后再试");
                return r.getLong(1);
            },gateway.appId(),openId);
        if(rows.isEmpty()) throw conflict("请先使用校园账号登录，在「我的」中绑定微信");
        var user=store.user(rows.getFirst());
        if(!user.enabled() || user.roles().isEmpty()) throw forbidden();
        if(store.changeRequired(user.id()) || sessions.requiresOtp(user))
            throw new OfficeError(403,"此账号请使用校园账号登录，完成密码或动态验证码核验");
        return sessions.issue(user,"wx_login");
    }

    @Transactional(noRollbackFor=CampusSessions.LoginError.class)
    public Object change(Ticket ticket,String password,String openId) {
        var actor=store.writing(ticket.token(),false);
        sessions.verify(actor.username(),password,true);
        long user=store.actor(ticket.token()).id();
        if(openId==null) {
            if(!WxInbox.revoke(store,user,user)) throw conflict("该账号尚未绑定微信");
            store.db.update("DELETE FROM campus_session WHERE school_id=1 AND user_id=?",user);
            return Map.of("ok",true);
        }
        var existing=binding(user,true);
        if(existing!=null) {
            if(!existing.appId.equals(gateway.appId()) || !existing.openId.equals(openId))
                throw conflict("请先解除原微信绑定");
        } else {
            try {
                store.db.update("INSERT INTO campus_wx_binding(school_id,user_id,app_id,open_id) VALUES(1,?,?,?)",
                    user,gateway.appId(),openId);
            } catch(DuplicateKeyException duplicate) { throw conflict("该微信或校园账号已绑定，请先解绑"); }
            store.audit(user,"wx_bind",user);
        }
        return status(user);
    }

    private boolean replay(long binding,String requestId,byte[] hash) {
        var hashes=store.db.queryForList("SELECT request_hash FROM campus_wx_consent WHERE binding_id=? AND request_id=?",
            byte[].class,binding,requestId);
        if(hashes.isEmpty()) return false;
        if(!Arrays.equals(hashes.getFirst(),hash)) throw conflict("请求号已使用，请重新授权");
        return true;
    }

    record Request(String id,Map<String,String> decisions,byte[] hash,long binding) {}

    // Check retries before exchanging a one-use code. Recheck under lock after exchange.
    Request request(long user,String requestId,Map<String,String> decisions) {
        var current=binding(user,false);
        if(current==null || !current.appId.equals(gateway.appId())) throw conflict("请先绑定当前小程序微信");
        StringBuilder normalized=new StringBuilder();
        for(var entry:new TreeMap<>(decisions).entrySet()) {
            var template=gateway.template(entry.getKey());
            if(template==null) throw invalid("该类订阅模板尚未开通");
            normalized.append(entry.getKey()).append(':').append(template).append(':').append(entry.getValue()).append('|');
        }
        var hash=OfficeStore.digest(normalized.toString().getBytes(StandardCharsets.UTF_8));
        if(replay(current.id,requestId,hash)) return null;
        return new Request(requestId,decisions,hash,current.id);
    }

    @Transactional
    public Status preferences(Ticket ticket,Request request,String openId) {
        var user=store.writing(ticket.token(),false).id();
        var current=binding(user,true);
        if(current==null) throw conflict("请先绑定微信");
        if(openId!=null) {
            if(current.id!=request.binding || !current.appId.equals(gateway.appId())
                || !current.openId.equals(openId)) throw conflict("请使用已绑定的微信重新授权");
            if(replay(current.id,request.id,request.hash)) return status(user);
            store.db.update("INSERT INTO campus_wx_consent(binding_id,request_id,request_hash) VALUES(?,?,?)",
                current.id,request.id,request.hash);
        }
        for(var entry:request.decisions.entrySet()) {
            String kind=entry.getKey(), decision=entry.getValue(), template=gateway.template(kind);
            if(template==null) template="";
            boolean accepted=decision.equals("accept");
            if(!accepted) WxInbox.stop(store,current.id,kind);
            store.db.update("""
                INSERT INTO campus_wx_subscription(binding_id,kind,template_id,decision,remaining)
                VALUES(?,?,?,?,?)
                ON DUPLICATE KEY UPDATE remaining=IF(?,IF(template_id=?,remaining+1,1),0),
                    template_id=?,decision=?,updated_at=UTC_TIMESTAMP(3)
                """,current.id,kind,template,decision,accepted?1:0,accepted,template,template,decision);
            store.audit(user,"wx_"+kind+"_"+decision,user);
        }
        return status(user);
    }
}
