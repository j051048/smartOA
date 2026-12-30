package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import static cn.campus.office.platform.OfficeError.*;

@Service
@Profile("local")
class CampusSessions {
    private static final System.Logger LOG=System.getLogger(CampusSessions.class.getName());
    private final OfficeStore store;
    private final String dummy;
    CampusSessions(OfficeStore store) {
        this.store=store;
        this.dummy=store.hashPassword(store.randomString(16));
    }
    private record Credential(long id,String hash,boolean locked,boolean enabled) {}

    private LoginError failed(long id,boolean enabled,boolean recheck) {
        if(enabled) store.db.update("""
            UPDATE campus_credential SET
            locked_until=IF(failed_attempts>=4,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 5 MINUTE),NULL),
            failed_attempts=MOD(failed_attempts+1,5) WHERE school_id=1 AND user_id=?
            """,id);
        // The audit actor FK cannot represent unknown accounts. Never log supplied identifiers or secrets.
        if(id!=0) {
            store.audit(id,recheck?"password_check_failed":"login_failed",id);
            if(enabled && store.count("""
                SELECT COUNT(*) FROM campus_credential WHERE school_id=1 AND user_id=? AND locked_until>UTC_TIMESTAMP(3)
                """,id)>0) store.audit(id,"login_locked",id);
        } else LOG.log(System.Logger.Level.WARNING,"event=login_failed reason=unknown_account");
        return new LoginError(recheck?400:401,recheck?"校园密码不正确":"账号、密码或验证码错误，或账号已停用");
    }

    OfficeStore.Account verify(String username,String password,boolean recheck) {
        var db=store.db;
        var credentials=db.query("""
            SELECT u.id,c.password_hash,c.locked_until>UTC_TIMESTAMP(3),u.enabled
            FROM campus_user u JOIN campus_credential c ON c.school_id=u.school_id AND c.user_id=u.id
            WHERE u.school_id=1 AND u.staff_code=? FOR UPDATE
            """,(r,n)->new Credential(r.getLong(1),r.getString(2),r.getBoolean(3),r.getBoolean(4)),username);
        Credential row=credentials.isEmpty()?new Credential(0,dummy,false,false):credentials.getFirst();
        if(row.locked) throw new LoginError(429,"尝试次数过多，请稍后再试");
        if(!store.passwords.matches(password,row.hash) || !row.enabled) throw failed(row.id,row.enabled,recheck);
        var user=store.user(row.id);
        if(user.roles().isEmpty()) throw forbidden();
        return user;
    }

    boolean requiresOtp(OfficeStore.Account user) {
        return store.factor.enabled() && user.has("super_admin");
    }

    void checkOtp(long id,Object otp) {
        long step=store.factor.verify(otp instanceof String value?value:null,java.time.Instant.now().getEpochSecond(),
            prior->store.count("""
                SELECT COUNT(*) FROM campus_audit WHERE school_id=1 AND event_code='admin_otp_used'
                AND object_id=? AND actor_id=?
                """,prior,id)>0);
        if(step<0) throw failed(id,true,false);
        store.audit(id,"admin_otp_used",step);
    }

    void replacePassword(long id,String previous,String next) {
        if(next.equals(previous)) throw invalid("新密码不能与原密码相同");
        store.db.update("""
            UPDATE campus_credential SET password_hash=?,failed_attempts=0,locked_until=NULL
            WHERE school_id=1 AND user_id=?
            """,store.hashPassword(next),id);
        store.db.update("DELETE FROM campus_session WHERE school_id=1 AND user_id=?",id);
        store.audit(id,"change_password",id);
    }

    Object issue(OfficeStore.Account user,String action) {
        var db=store.db;
        // Expiry is enforced on every request. Retention and purge belong to the audited maintenance job.
        var token=store.randomString(32);
        db.update("INSERT INTO campus_session VALUES(?,1,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 8 HOUR))",
            store.sessionHash(token),user.id());
        store.audit(user.id(),action,user.id());
        return Map.of("user",user,"token",token);
    }

    static final class LoginError extends OfficeError {
        LoginError(int code,String message) { super(code,message); }
    }
}
