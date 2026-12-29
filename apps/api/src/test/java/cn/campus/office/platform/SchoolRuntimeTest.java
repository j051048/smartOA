package cn.campus.office.platform;

import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;
import static org.junit.jupiter.api.Assertions.*;

class SchoolRuntimeTest {
    private MockEnvironment school() {
        var env=new MockEnvironment().withProperty("CAMPUS_SCHOOL_CODE","academy")
            .withProperty("CAMPUS_SCHOOL_DB_PORT","3306").withProperty("CAMPUS_SCHOOL_DB_USER","academy_app")
            .withProperty("CAMPUS_SCHOOL_DB_PASSWORD","unusable").withProperty("spring.profiles.active","school")
            .withProperty("spring.datasource.username","academy_app").withProperty("spring.datasource.password","unusable")
            .withProperty("spring.sql.init.mode","never").withProperty("server.address","127.0.0.1");
        env.setActiveProfiles("school","local");
        return env.withProperty("spring.datasource.url",SchoolRuntime.url(env::getProperty));
    }

    @Test void schoolModeAndPilotAreSeparate() {
        SchoolRuntime.check(new MockEnvironment());
        SchoolRuntime.check(school());
        var env=school();
        env.setActiveProfiles("local");
        assertThrows(IllegalStateException.class,()->SchoolRuntime.check(env));
        assertThrows(IllegalStateException.class,()->SchoolRuntime.check(school().withProperty("spring.profiles.active","local,school")));
        assertThrows(IllegalStateException.class,()->SchoolRuntime.check(school().withProperty("CAMPUS_SCHOOL_INITIAL_PASSWORD","unused")));
    }

    @Test void runtimeCannotApplyPilotDdlOrSwitchTarget() {
        for(String key:new String[]{"spring.datasource.url","spring.datasource.username","spring.datasource.password",
                "server.address","spring.sql.init.mode","CAMPUS_SCHOOL_DB_PASSWORD","CAMPUS_SCHOOL_DB_USER"})
            assertThrows(IllegalStateException.class,()->SchoolRuntime.check(school().withProperty(key," ")));
        assertThrows(IllegalStateException.class,()->SchoolRuntime.check(school().withProperty("spring.sql.init.mode","always")));
        assertThrows(IllegalStateException.class,()->SchoolRuntime.check(school().withProperty("server.address","0.0.0.0")));
    }

    @Test void schoolHallListIsOptionalAndPreservesDisplayOrder() {
        assertTrue(SchoolRuntime.halls(null).isEmpty());
        assertTrue(SchoolRuntime.halls("").isEmpty());
        assertTrue(SchoolRuntime.halls("[]").isEmpty());
        assertEquals(java.util.List.of("南区一楼","北区，二楼"),SchoolRuntime.halls("[\" 南区一楼 \",\"北区，二楼\"]"));
        assertEquals(60,SchoolRuntime.halls("[\""+"食".repeat(60)+"\"]").getFirst().length());
    }

    @Test void rejectInvalidSchoolHallNamesAndDuplicateKeys() {
        for(String raw:new String[]{"{}","null","a","[] true","[1]","[null]","[\"\\n\"]","[\"\\u200B\"]",
                "[\" \"]","[\"东区\",\" 东区 \"]","[\"Hall A\",\"hall Ａ\"]","[\""+"食".repeat(61)+"\"]"})
            assertThrows(IllegalStateException.class,()->SchoolRuntime.halls(raw));
    }

    @Test void databaseNamesAndPortsAreRestricted() {
        for(String code:new String[]{"office","pilot","campus_pilot","school?param","UPPER","abc/abc"})
            assertThrows(IllegalStateException.class,()->SchoolRuntime.url(school().withProperty("CAMPUS_SCHOOL_CODE",code)::getProperty));
        for(String port:new String[]{"0","65536","3306/x","3306?"})
            assertThrows(IllegalStateException.class,()->SchoolRuntime.url(school().withProperty("CAMPUS_SCHOOL_DB_PORT",port)::getProperty));
        assertThrows(IllegalStateException.class,()->SchoolRuntime.url(school().withProperty("CAMPUS_SCHOOL_DB_USER","root")::getProperty));
    }
}
