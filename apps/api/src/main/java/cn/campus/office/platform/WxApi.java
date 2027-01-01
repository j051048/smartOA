package cn.campus.office.platform;

import java.sql.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

@RestController @Profile("local")
@RequestMapping("/api/v1")
class WxApi {
    private final OfficeStore store;
    private final WxGateway gateway;
    private final WxAccounts accounts;
    private final WxEvents events;
    WxApi(OfficeStore store,WxGateway gateway,WxAccounts accounts,WxEvents events) {
        this.store=store; this.gateway=gateway; this.accounts=accounts; this.events=events;
    }

    @GetMapping("/auth/wechat/config")
    Object config() { return gateway.config(); }

    @PostMapping("/auth/wechat/login")
    Object login(@RequestBody Map<String,Object> body) {
        return accounts.login(gateway.exchange(new Fields(body).only("code").text("code",128)));
    }

    @GetMapping("/auth/wechat")
    Object status(@AuthenticationPrincipal Ticket ticket) { return accounts.status(ticket.user().id()); }

    @PostMapping("/auth/wechat/bind")
    Object bind(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var f=new Fields(body).only("code","password");
        return accounts.change(ticket,f.password("password"),gateway.exchange(f.text("code",128)));
    }

    @PostMapping("/auth/wechat/unbind")
    Object unbind(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        return accounts.change(ticket,new Fields(body).only("password").password("password"),null);
    }

    @PostMapping("/auth/wechat/subscribe")
    Object subscribe(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var f=new Fields(body).only("requestId","code","decisions");
        if(!(body.get("decisions") instanceof Map<?,?> input) || input.isEmpty())
            throw invalid("请选择授权类型");
        var decisions=new TreeMap<String,String>();
        for(var entry:input.entrySet()) {
            if(!(entry.getKey() instanceof String kind) || !WxGateway.KINDS.contains(kind)
                || !(entry.getValue() instanceof String value) || !Set.of("accept","reject","ban","filter").contains(value))
                throw invalid("请核对订阅结果");
            decisions.put(kind,value);
        }
        String code=f.text("code",128);
        var request=accounts.request(ticket.user().id(),AnnouncementRules.requestId(f),decisions);
        return request==null?status(ticket):accounts.preferences(ticket,request,gateway.exchange(code));
    }

    @PostMapping("/auth/wechat/disable")
    Object disable(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        String kind=new Fields(body).only("kind").text("kind",10);
        if(!WxGateway.KINDS.contains(kind)) throw invalid("请选择订阅类型");
        return accounts.preferences(ticket,new WxAccounts.Request(null,Map.of(kind,"off"),null,0),null);
    }

    record Message(long id,String module,long objectId,String kind,String title,String summary,
                   String createdAt,String readAt,String delivery,boolean openable,Long paymentBatchId,MealRoster.Gap mealGap) {}
    private Message message(ResultSet rs,OfficeStore.Account user) throws SQLException {
        long id=rs.getLong("object_id");
        String module=rs.getString("module"), kind=rs.getString("kind"), key=rs.getString("event_key");
        boolean gap="meal".equals(module) && key.startsWith("gap-");
        var target=gap?MealRoster.gap(store,user,id,key):null;
        boolean openable=gap?target!=null:events.visible(user,module,id,key,kind);
        Timestamp read=rs.getTimestamp("read_at");
        return new Message(rs.getLong("id"),module,id,kind,rs.getString("title"),rs.getString("summary"),
            rs.getTimestamp("created_at").toInstant().toString(),read==null?null:read.toInstant().toString(),
            rs.getString("delivery"),openable,openable && "claim".equals(module)?WxPaymentMessages.batchId(key):null,target);
    }

    @GetMapping("/messages") @Transactional(readOnly=true)
    public Object messages(@AuthenticationPrincipal Ticket ticket) {
        var user=ticket.user();
        var items=store.db.query("""
            SELECT * FROM campus_wx_message WHERE school_id=1 AND recipient_id=? ORDER BY id DESC LIMIT 100
            """,(rs,n)->message(rs,user),user.id());
        return Map.of("items",items,"unread",items.stream().filter(m->m.readAt==null).count());
    }

    @PostMapping("/messages/{id}/read") @Transactional
    public Object read(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> body) {
        new Fields(body).only();
        var user=store.writing(ticket.token(),false);
        store.db.update("""
            UPDATE campus_wx_message SET read_at=COALESCE(read_at,UTC_TIMESTAMP(3)),
                delivery=IF(delivery IN ('queued','retry'),'skipped',delivery)
            WHERE school_id=1 AND recipient_id=? AND id=?
            """,user.id(),id);
        return store.db.query("SELECT * FROM campus_wx_message WHERE school_id=1 AND recipient_id=? AND id=?",
            (rs,n)->message(rs,user),user.id(),id).stream().findFirst().orElseThrow(OfficeError::missing);
    }

    @GetMapping("/admin/wechat/overview") @Transactional(readOnly=true)
    public Object overview(@AuthenticationPrincipal Ticket ticket) {
        if(!ticket.user().has("super_admin")) throw forbidden();
        var counts=new TreeMap<String,Long>();
        for(String status:List.of("inbox","queued","sending","retry","sent","failed","skipped","unknown"))
            counts.put(status,0L);
        store.db.query("SELECT delivery,COUNT(*) FROM campus_wx_message WHERE school_id=1 GROUP BY delivery",
            (r,n)->counts.put(r.getString(1),r.getLong(2)));
        var modules=store.db.query("""
            SELECT module,COUNT(*),SUM(delivery='sent'),SUM(delivery='failed')
            FROM campus_wx_message WHERE school_id=1 GROUP BY module ORDER BY module
            """,(r,n)->Map.of("module",r.getString(1),"total",r.getLong(2),"sent",r.getLong(3),"failed",r.getLong(4)));
        return Map.of("enabled",gateway.enabled(),"bound",store.count(
            "SELECT COUNT(*) FROM campus_wx_binding WHERE school_id=1"),"counts",counts,"modules",modules);
    }
}
