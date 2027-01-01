package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.env.Environment;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.stereotype.Component;
import static cn.campus.office.platform.OfficeError.*;

@Component
@Profile("local")
class OfficeStore {
    static final long SCHOOL = 1;
    static final List<String> STEPS=List.of("department_head","finance","supervising_leader","school_leader");
    static final Set<String> ROLES=Set.of("teacher","department_head","finance","supervising_leader","school_leader",
        "administrator","super_admin","repairer","vendor");
    final JdbcTemplate db;
    final BCryptPasswordEncoder passwords=new BCryptPasswordEncoder(11);
    private final SecureRandom random=new SecureRandom();
    final boolean school;
    final AdminFactor factor;
    OfficeStore(JdbcTemplate db) { this(db,null); }
    @Autowired
    OfficeStore(JdbcTemplate db,Environment env) {
        this.db=db;
        school=env!=null && env.matchesProfiles("school");
        factor=new AdminFactor(school,env==null?null:env.getProperty("CAMPUS_ADMIN_TOTP_SECRET"));
    }

    record Account(long id,String username,String name,long unitId,String unitName,List<String> roles,boolean enabled) {
        boolean has(String role) { return roles.contains(role); }
        boolean repairWorker() { return has("repairer") || has("vendor"); }
        boolean eligible(int stage,long unit) {
            return stage>=1 && stage<=4 && has(STEPS.get(stage-1)) && (stage%2==0 || unitId==unit);
        }
    }
    static byte[] digest(byte[] data) {
        try { return MessageDigest.getInstance("SHA-256").digest(data); }
        catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }
    String randomString(int bytes) {
        byte[] raw=new byte[bytes]; random.nextBytes(raw);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
    }
    String hashPassword(String value) {
        int length=value.codePointCount(0,value.length());
        if(value.isBlank() || length<10 || length>64 || value.getBytes(StandardCharsets.UTF_8).length>72)
            throw invalid("密码需 10 至 64 位，不超过 72 字节");
        return passwords.encode(value);
    }
    long insertedId() {
        return db.queryForObject("SELECT LAST_INSERT_ID()",Long.class);
    }
    long count(String sql,Object... args) { return db.queryForObject(sql,Long.class,args); }

    void audit(long actor,String action,long target) {
        db.update("INSERT INTO campus_audit(school_id,actor_id,event_code,object_id) VALUES(1,?,?,?)",actor,action,target);
    }
    void auditBatch(long actor,String action,List<Long> targets) {
        db.batchUpdate("INSERT INTO campus_audit(school_id,actor_id,event_code,object_id) VALUES(1,?,?,?)",
            targets,200,(statement,target)->{
                statement.setLong(1,actor);
                statement.setString(2,action);
                statement.setLong(3,target);
            });
    }
    private static final String ACCOUNTS="""
        SELECT u.id,u.staff_code,u.display_name,u.home_unit_id,o.name,u.enabled,
          (SELECT GROUP_CONCAT(g.role_code ORDER BY g.role_code) FROM campus_role_grant g
           WHERE g.school_id=u.school_id AND g.user_id=u.id AND g.unit_id=u.home_unit_id) AS roles
        FROM campus_user u JOIN campus_org_unit o ON o.id=u.home_unit_id AND o.school_id=u.school_id
        WHERE u.school_id=1
        """;
    List<Account> accounts(Long id) {
        return readAccounts(id==null ? " ORDER BY u.id" : " AND u.id=?",id==null ? new Object[0] : new Object[]{id});
    }
    // Fetch only routing candidates. Keep all their home roles and stable ID order, including
    // cross-department supervisors. Never cache a grant beyond the current operation.
    List<Account> approvers() {
        return readAccounts("""
            AND u.enabled AND u.id IN (
                SELECT DISTINCT g.user_id FROM campus_role_grant g WHERE g.school_id=1
                    AND g.role_code IN ('department_head','finance','supervising_leader','school_leader')
            ) ORDER BY u.id
            """);
    }
    private List<Account> readAccounts(String filter,Object... params) {
        return db.query(ACCOUNTS+filter,
            (rs,n)->new Account(rs.getLong(1),rs.getString(2),rs.getString(3),rs.getLong(4),rs.getString(5),
                rs.getString(7)==null ? List.of() : List.of(rs.getString(7).split(",")),rs.getBoolean(6)),params);
    }
    Account user(long id) { return accounts(id).stream().findFirst().orElseThrow(OfficeError::missing); }
    String token(String authorization) {
        if(authorization==null || !authorization.matches("Bearer [A-Za-z0-9_-]{43}")) throw expired();
        return authorization.substring(7);
    }
    byte[] tokenHash(String token) { return digest(token.getBytes(StandardCharsets.US_ASCII)); }
    byte[] sessionHash(String token) {
        byte[] hash=tokenHash(token);
        return school?factor.sessionHash(hash):hash;
    }
    // A school credential starts as temporary. The latest self-service change must follow any reset.
    boolean changeRequired(long user) {
        return school && count("""
            SELECT COALESCE(MAX(IF(event_code='change_password',id,NULL)),0)
                <= COALESCE(MAX(IF(event_code='reset_password',id,NULL)),0)
            FROM campus_audit WHERE school_id=1 AND object_id=? AND event_code IN ('change_password','reset_password')
            """,user)==1;
    }
    Account actor(String token) { return currentSession(sessionHash(token)); }
    private Account currentSession(byte[] digest) {
        List<Long> ids=db.queryForList("""
            SELECT user_id FROM campus_session WHERE school_id=1 AND token_hash=? AND expires_at>UTC_TIMESTAMP(3)
            """,Long.class,digest);
        if(ids.isEmpty()) throw expired();
        Account user=user(ids.getFirst());
        if(!user.enabled() || user.roles().isEmpty()) throw expired();
        return user;
    }
    // Serialize directory mutations with route creation. Independent claims can proceed concurrently.
    Account writing(String token,boolean directory) {
        return writingSession(sessionHash(token),directory);
    }
    // The export queue only retains the server-side lookup digest, never the user's credential.
    Account writingSession(byte[] digest,boolean directory) {
        db.queryForObject("SELECT id FROM campus_school WHERE id=1 "+(directory ? "FOR UPDATE" : "FOR SHARE"),Long.class);
        return currentSession(digest);
    }
    void grant(long user,long unit,List<String> roles) {
        for(String role:roles) db.update("INSERT INTO campus_role_grant(school_id,user_id,unit_id,role_code) VALUES(1,?,?,?)",user,unit,role);
    }
    long createUser(String username,String name,long unit,List<String> roles,boolean enabled,String password) {
        return createWithHash(username,name,unit,roles,enabled,hashPassword(password));
    }
    long createWithHash(String username,String name,long unit,List<String> roles,boolean enabled,String encoded) {
        db.update("INSERT INTO campus_user(school_id,home_unit_id,staff_code,display_name,enabled) VALUES(1,?,?,?,?)",
            unit,username,name,enabled);
        long id=insertedId();
        db.update("INSERT INTO campus_credential(school_id,user_id,password_hash) VALUES(1,?,?)",id,encoded);
        grant(id,unit,roles);
        return id;
    }
}
