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
        for(String key:java.util.List.of("CAMPUS_COMPANY_AI_KEY","CAMPUS_COMPANY_AI_URL")){
            SchoolRuntime.check(school().withProperty(key,"test"));
            assertThrows(IllegalStateException.class,()->SchoolRuntime.check(new MockEnvironment().withProperty(key,"test")));
        }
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

    @Test void containerRequiresDedicatedTlsDatabaseAndConsistentMode() {
        var env=school().withProperty("CAMPUS_CONTAINER","true").withProperty("CAMPUS_ENV","school")
            .withProperty("server.address","0.0.0.0").withProperty("CAMPUS_SCHOOL_DB_HOST","db.school-1.internal");
        assertThrows(IllegalStateException.class,()->SchoolRuntime.url(env::getProperty));
        env.setProperty("CAMPUS_SCHOOL_DB_TLS","VERIFY_IDENTITY");
        assertTrue(SchoolRuntime.url(env::getProperty).endsWith("sslMode=VERIFY_IDENTITY"));
        env.setProperty("spring.datasource.url",SchoolRuntime.url(env::getProperty));
        SchoolRuntime.check(env);
        for(String host:new String[]{"db:3306","db,db2","db?","db/public","db..internal","-db","db@evil"})
            assertThrows(IllegalStateException.class,()->SchoolRuntime.url(env.withProperty("CAMPUS_SCHOOL_DB_HOST",host)::getProperty));
        assertThrows(IllegalStateException.class,()->SchoolRuntime.url(school().withProperty("CAMPUS_SCHOOL_DB_TLS","DISABLED")::getProperty));
        assertEquals(java.io.File.separatorChar=='\\'?"risk/requirements-ocr-win.lock":"paddle_ocr/requirements.lock",
            LocalDocumentProcess.OCR_LOCK);
        assertThrows(IllegalStateException.class,()->SchoolRuntime.check(school().withProperty("CAMPUS_SCHOOL_BACKUP_KEY","test")));
        assertThrows(IllegalStateException.class,()->SchoolRuntime.check(school().withProperty("CAMPUS_ENV","demo")));
        assertThrows(IllegalStateException.class,()->SchoolRuntime.check(school().withProperty("CAMPUS_MYSQL_PASSWORD","unused")));
        assertThrows(IllegalStateException.class,()->SchoolRuntime.check(new MockEnvironment().withProperty("CAMPUS_CONTAINER","true")));
    }

    @Test void rejectIncompleteInterruptedAndModifiedHistory() {
        var files=SchoolSchema.manifest();
        assertTrue(files.size()>=34);
        SchoolSchema.check(files,files);
        var incomplete=assertThrows(IllegalStateException.class,()->SchoolSchema.check(files,files.subList(0,32)));
        assertTrue(incomplete.getMessage().contains("recorded 32 of "+files.size()));
        assertTrue(incomplete.getMessage().contains(files.get(32).name()) && incomplete.getMessage().contains("school-migrate.mjs apply"));
        var rows=new java.util.ArrayList<>(files);
        var entry=files.getFirst();
        rows.set(0,new SchoolSchema.Entry(1,entry.name(),entry.hash(),"baseline"));
        SchoolSchema.check(files,rows);
        rows.set(0,new SchoolSchema.Entry(1,entry.name(),entry.hash(),"running"));
        var interrupted=assertThrows(IllegalStateException.class,()->SchoolSchema.check(files,rows));
        assertTrue(interrupted.getMessage().contains("state running") && interrupted.getMessage().contains("school-migrate.mjs plan"));
        rows.set(0,new SchoolSchema.Entry(1,entry.name(),"0".repeat(64),"applied"));
        var modified=assertThrows(IllegalStateException.class,()->SchoolSchema.check(files,rows));
        assertTrue(modified.getMessage().contains("Do not delete history rows"));
        var newer=assertThrows(IllegalStateException.class,()->SchoolSchema.check(files.subList(0,32),files));
        assertTrue(newer.getMessage().contains("newer than this API") && newer.getMessage().contains("same revision"));
        assertTrue(SchoolRuntime.databaseTlsHint(new IllegalStateException("startup",new javax.net.ssl.SSLHandshakeException("PKIX path building failed"))).contains("CAMPUS_SCHOOL_DB_CA"));
        var sql=new java.sql.SQLException("Communications link failure");
        sql.setNextException(new java.sql.SQLException("SSL connection closed"));
        assertTrue(SchoolRuntime.databaseTlsHint(sql).contains("Database TLS"));
        assertNull(SchoolRuntime.databaseTlsHint(new IllegalStateException("Communications link failure")));
        assertNull(SchoolRuntime.databaseTlsHint(null));
    }

    @Test void databaseNamesAndPortsAreRestricted() {
        for(String code:new String[]{"office","pilot","campus_pilot","school?param","UPPER","abc/abc"})
            assertThrows(IllegalStateException.class,()->SchoolRuntime.url(school().withProperty("CAMPUS_SCHOOL_CODE",code)::getProperty));
        for(String port:new String[]{"0","65536","3306/x","3306?"})
            assertThrows(IllegalStateException.class,()->SchoolRuntime.url(school().withProperty("CAMPUS_SCHOOL_DB_PORT",port)::getProperty));
        assertThrows(IllegalStateException.class,()->SchoolRuntime.url(school().withProperty("CAMPUS_SCHOOL_DB_USER","root")::getProperty));
    }
}
