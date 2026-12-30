package cn.campus.office.platform;

import java.security.SecureRandom;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

/** OAuth proves possession of a WeChat account, never a right to a work order. */
@RestController @Profile("local")
class RepairOfficialApi {
    private static final String ROOT="/api/v1/repairs/official";
    private final OfficeStore store;
    private final RepairProviders providers;
    private final CampusSessions sessions;
    private final RepairOfficialGateway gateway;
    private final SecureRandom random=new SecureRandom();

    RepairOfficialApi(OfficeStore store,RepairProviders providers,CampusSessions sessions,RepairOfficialGateway gateway) {
        this.store=store; this.providers=providers; this.sessions=sessions; this.gateway=gateway;
    }
    record Status(boolean enabled,boolean eligible,boolean bound,String boundAt) {}
    record Start(String url,String expiresAt) {
        @Override public String toString() { return "Official account authorization"; }
    }
    private static long vendor(OfficeStore.Account account) {
        if(!account.has("vendor") || !account.enabled()) throw forbidden();
        return account.id();
    }
    private long lock(Ticket ticket) {
        long id=vendor(store.writing(ticket.token(),false));
        store.db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,id);
        return id;
    }
    private long eligible(long id) {
        long version=providers.activeVersion(id);
        if(version<=0) throw forbidden();
        return version;
    }

    @GetMapping(ROOT) @Transactional(readOnly=true)
    public Status status(@AuthenticationPrincipal Ticket ticket) {
        long user=vendor(ticket.user());
        var rows=store.db.query("SELECT created_at FROM campus_official_binding WHERE school_id=1 AND user_id=?",
            (rs,i)->rs.getTimestamp(1).toInstant().toString(),user);
        return new Status(gateway.enabled(),providers.activeVersion(user)>0,!rows.isEmpty(),rows.isEmpty()?null:rows.getFirst());
    }

    @PostMapping(ROOT+"/start") @Transactional
    public Start start(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        new Fields(body).only();
        long user=lock(ticket);
        long version=eligible(user);
        gateway.requireEnabled();
        if(status(ticket).bound()) throw conflict("已绑定服务号，请先解绑");
        String state=HexFormat.of().formatHex(store.tokenHash(store.randomString(32)));
        Instant expiry=Instant.now().plusSeconds(300);
        store.db.update("DELETE FROM campus_official_oauth WHERE school_id=1 AND user_id=?",user);
        store.db.update("""
            INSERT INTO campus_official_oauth
                (school_id,user_id,provider_version,app_id,state_hash,session_hash,expires_at)
            VALUES(1,?,?,?,?,?,?)
            """,user,version,gateway.appId(),store.tokenHash(state),store.sessionHash(ticket.token()),Timestamp.from(expiry));
        return new Start(gateway.authorize(state),expiry.toString());
    }

    // One small script-free HTML page. No user-controlled value, access token or OAuth error is reflected.
    static ResponseEntity<String> page(int status,String code) {
        String content=code==null?"<h1>授权未完成</h1><p>请回到校园维修页面，重新发起服务号绑定。</p>":
            "<h1>外协维修服务号</h1><p>仅在本人发起绑定的校园维修页面输入此确认码。</p><strong>"+code+
            "</strong><p>请勿转发或告诉他人。若非本人操作，请直接关闭此页。</p>";
        return ResponseEntity.status(status).contentType(MediaType.parseMediaType("text/html;charset=UTF-8"))
            .cacheControl(CacheControl.noStore()).header("Referrer-Policy","no-referrer")
            .header("Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
            .body("""
                <!doctype html><html lang="zh-CN"><meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1"><title>校园维修 · 服务号授权</title>
                <style>body{background:#eef5f3;color:#153e3a;font:17px/1.65 sans-serif;margin:9vh auto;padding:24px;max-width:440px}
                h1{font-size:24px}strong{display:block;background:white;color:#006b5f;padding:18px 8px;border-radius:14px;
                text-align:center;letter-spacing:.12em;font-size:32px}</style><body>
                """+content+"</body></html>");
    }

    @GetMapping(RepairOfficialGateway.CALLBACK)
    public ResponseEntity<String> callback(@RequestParam(required=false) String state,@RequestParam(required=false) String code) {
        if(state==null || !state.matches("[0-9a-f]{64}")) return page(400,null);
        // Autocommit this claim before the network request. Neither a failed exchange nor a replay can bind.
        byte[] hash=store.tokenHash(state);
        if(store.db.update("""
            UPDATE campus_official_oauth SET claimed=1
            WHERE school_id=1 AND app_id=? AND state_hash=? AND expires_at>UTC_TIMESTAMP(3) AND claimed=0
            """,gateway.appId(),hash)!=1) return page(400,null);
        String openId;
        try { openId=gateway.exchange(code); }
        catch(OfficeError rejected) { return page(rejected.status,null); }
        String challenge=String.format(Locale.ROOT,"%08d",random.nextInt(100_000_000));
        if(store.db.update("""
            UPDATE campus_official_oauth SET open_id=?,challenge_hash=?
            WHERE school_id=1 AND state_hash=? AND claimed=1 AND expires_at>UTC_TIMESTAMP(3)
            """,openId,store.passwords.encode(challenge),hash)!=1) return page(400,null);
        return page(200,challenge);
    }

    private static final class WrongChallenge extends OfficeError {
        WrongChallenge() { super(400,"确认码无效或已过期，请核对本次授权或重新发起"); }
    }

    @PostMapping(ROOT+"/confirm")
    @Transactional(noRollbackFor={CampusSessions.LoginError.class,WrongChallenge.class})
    public Status confirm(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var f=new Fields(body).only("password","verifyCode");
        long user=lock(ticket),version=eligible(user);
        gateway.requireEnabled();
        sessions.verify(ticket.user().username(),f.password("password"),true);
        String code=f.text("verifyCode",8);
        if(!code.matches("[0-9]{8}")) throw new WrongChallenge();
        var hashes=store.db.queryForList("""
            SELECT challenge_hash FROM campus_official_oauth WHERE school_id=1 AND user_id=? AND app_id=?
              AND provider_version=? AND session_hash=? AND expires_at>UTC_TIMESTAMP(3)
              AND challenge_hash IS NOT NULL AND attempts<5 FOR UPDATE
            """,String.class,user,gateway.appId(),version,store.sessionHash(ticket.token()));
        if(hashes.isEmpty()) throw new WrongChallenge();
        if(!store.passwords.matches(code,hashes.getFirst())) {
            store.db.update("UPDATE campus_official_oauth SET attempts=attempts+1 WHERE school_id=1 AND user_id=?",user);
            throw new WrongChallenge();
        }
        try {
            if(store.db.update("""
                INSERT INTO campus_official_binding(school_id,user_id,provider_version,app_id,open_id)
                SELECT school_id,user_id,provider_version,app_id,open_id FROM campus_official_oauth
                WHERE school_id=1 AND user_id=? AND expires_at>UTC_TIMESTAMP(3)
                """,user)!=1) throw new WrongChallenge();
        } catch(DuplicateKeyException duplicate) { throw conflict("该微信或维修账号已绑定服务号，请先解绑"); }
        store.db.update("DELETE FROM campus_official_oauth WHERE school_id=1 AND user_id=?",user);
        store.audit(user,"repair_official_bind",user);
        return status(ticket);
    }

    @PostMapping(ROOT+"/unbind") @Transactional(noRollbackFor=CampusSessions.LoginError.class)
    public Status unbind(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        long user=lock(ticket);
        sessions.verify(ticket.user().username(),new Fields(body).only("password").password("password"),true);
        if(!status(ticket).bound()) throw conflict("当前账号未绑定服务号");
        RepairOfficial.revoke(store,user);
        store.audit(user,"repair_official_unbind",user);
        return status(ticket);
    }
}
