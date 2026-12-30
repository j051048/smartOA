package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.env.MockEnvironment;
import static org.junit.jupiter.api.Assertions.*;

class AdminFactorTest {
    // RFC 6238 Appendix B public SHA-1 test key. Never provision this fixture in a school.
    static final String VECTOR="GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    final AdminFactor factor=new AdminFactor(true,VECTOR);

    @Test void sixDigitVectorsIncludingLeadingZerosAndBeyond2038() {
        Map.of(59L,"287082",1111111109L,"081804",1111111111L,"050471",1234567890L,"005924",
            2000000000L,"279037",20000000000L,"353130").forEach((at,code)->
                assertEquals(at/30,factor.verify(code,at,step->false)));
    }

    @Test void allowOneStepClockSkewAndRejectUsedOrMalformedValues() {
        assertEquals(1,factor.verify("287082",60,step->false));
        assertEquals(1,factor.verify("287082",29,step->false));
        assertEquals(-1,factor.verify("287082",90,step->false));
        assertEquals(-1,factor.verify("287082",60,step->step==1));
        for(String code:Arrays.asList(null," 287082","28708","28708A","287083"))
            assertEquals(-1,factor.verify(code,59,step->false));
    }

    @Test void rejectNonSchoolOrInvalidSeedsAndScopePriorSessions() {
        assertThrows(IllegalStateException.class,()->new AdminFactor(false,VECTOR));
        for(String text:List.of("","not-a-seed","0".repeat(32),"A".repeat(33)))
            assertThrows(IllegalStateException.class,()->new AdminFactor(true,text));
        var env=new MockEnvironment();
        env.setActiveProfiles("school","local");
        String token="token";
        var local=new OfficeStore(null);
        var noOtp=new OfficeStore(null,env);
        var otp=new OfficeStore(null,env.withProperty("CAMPUS_ADMIN_TOTP_SECRET",VECTOR));
        assertArrayEquals(local.tokenHash(token),local.sessionHash(token));
        assertFalse(Arrays.equals(local.sessionHash(token),noOtp.sessionHash(token)));
        assertFalse(Arrays.equals(otp.sessionHash(token),noOtp.sessionHash(token)));
        assertFalse(Arrays.equals(otp.sessionHash(token),new AdminFactor(true,"B".repeat(32)).sessionHash(local.tokenHash(token))));
        assertArrayEquals(otp.tokenHash(token),noOtp.tokenHash(token));
    }

    @Test void restoreMayRotateButCannotOmitPreviouslyUsedFactor() {
        var env=new MockEnvironment();
        env.setActiveProfiles("school","local");
        var missing=new OfficeStore(null,env) {
            @Override long count(String sql,Object... args) { return 1; }
        };
        assertThrows(IllegalStateException.class,()->SchoolRuntime.verifyAdminFactor(missing));
        env.setProperty("CAMPUS_ADMIN_TOTP_SECRET",VECTOR);
        SchoolRuntime.verifyAdminFactor(new OfficeStore(null,env) {
            @Override long count(String sql,Object... args) { return 1; }
        });
        assertThrows(IllegalStateException.class,()->SchoolRuntime.verifyAdminFactor(new OfficeStore(null,env) {
            @Override long count(String sql,Object... args) { return 2; }
        }));
    }

    @Test void pendingChangesAndOtpMustBothFinishBeforeSession() {
        var db=new JdbcTemplate() {
            @Override public <T> T queryForObject(String sql,Class<T> type) { return type.cast(1L); }
        };
        var account=new OfficeStore.Account(7,"admin","校务",1,"校办",List.of("super_admin"),true);
        var store=new OfficeStore(db) {
            @Override boolean changeRequired(long user) { return true; }
        };
        List<String> steps=new ArrayList<>();
        var api=new AuthenticationApi(store,new CampusSessions(store) {
            @Override OfficeStore.Account verify(String username,String password,boolean recheck) { return account; }
            @Override boolean requiresOtp(OfficeStore.Account actor) { return true; }
            @Override void checkOtp(long id,Object code) { steps.add("otp"); }
            @Override void replacePassword(long id,String current,String next) { steps.add("password"); }
            @Override Object issue(OfficeStore.Account user,String action) { steps.add("token"); return Map.of(); }
        });
        Map<String,Object> body=new HashMap<>(Map.of("username","admin","password","first"));
        var pending=Map.of("passwordChangeRequired",true,"otpRequired",true);
        assertEquals(pending,api.login(body));
        body.put("otp","123456");
        assertEquals(pending,api.login(body));
        assertTrue(steps.isEmpty());
        body.put("newPassword","fresh-value");
        api.login(body);
        assertEquals(List.of("otp","password","token"),steps);
    }
}
