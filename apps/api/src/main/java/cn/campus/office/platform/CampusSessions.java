package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import static cn.campus.office.platform.OfficeError.*;

@Service
@Profile("local")
class CampusSessions {
    private final OfficeStore store;
    private final String dummy;
    CampusSessions(OfficeStore store) {
        this.store=store;
        this.dummy=store.hashPassword(store.randomString(16));
    }
    private record Credential(long id,String hash,boolean locked,boolean enabled) {}

    OfficeStore.Account verify(String username,String password,boolean recheck) {
        var db=store.db;
        var credentials=db.query("""
            SELECT u.id,c.password_hash,c.locked_until>UTC_TIMESTAMP(3),u.enabled
            FROM campus_user u JOIN campus_credential c ON c.school_id=u.school_id AND c.user_id=u.id
            WHERE u.school_id=1 AND u.staff_code=? FOR UPDATE
            """,(r,n)->new Credential(r.getLong(1),r.getString(2),r.getBoolean(3),r.getBoolean(4)),username);
        Credential row=credentials.isEmpty()?new Credential(0,dummy,false,false):credentials.getFirst();
        if(row.locked) throw new LoginError(429,"尝试次数过多，请稍后再试");
        if(!store.passwords.matches(password,row.hash) || !row.enabled) {
            if(row.enabled) db.update("""
                UPDATE campus_credential SET
                locked_until=IF(failed_attempts>=4,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 5 MINUTE),NULL),
                failed_attempts=MOD(failed_attempts+1,5) WHERE school_id=1 AND user_id=?
                """,row.id);
            throw new LoginError(recheck?400:401,recheck?"校园密码不正确":"账号或密码错误，或账号已停用");
        }
        var user=store.user(row.id);
        if(user.roles().isEmpty()) throw forbidden();
        db.update("UPDATE campus_credential SET failed_attempts=0,locked_until=NULL WHERE school_id=1 AND user_id=?",row.id);
        return user;
    }

    Object issue(OfficeStore.Account user,String action) {
        var db=store.db;
        // Expiry is enforced on every request. Retention and purge belong to the audited maintenance job.
        var token=store.randomString(32);
        db.update("INSERT INTO campus_session VALUES(?,1,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 8 HOUR))",
            store.tokenHash(token),user.id());
        store.audit(user.id(),action,user.id());
        return Map.of("user",user,"token",token);
    }

    static final class LoginError extends OfficeError {
        LoginError(int code,String message) { super(code,message); }
    }
}
