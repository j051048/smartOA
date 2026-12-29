package cn.campus.office.platform;

import cn.campus.office.CampusApplication;
import java.net.URI;
import java.util.Map;
import org.springframework.boot.SpringApplication;
import org.springframework.context.annotation.*;
import org.springframework.core.env.*;
import tools.jackson.databind.ObjectMapper;

/** Test classpath only. Both endpoints and the database are pinned to an isolated pilot. */
public class WxPilot {
    public static void main(String[] args) {
        new SpringApplication(CampusApplication.class,WxPilot.class).run(
            "--spring.profiles.active=local","--server.address=127.0.0.1","--server.port=18080",
            "--campus.risk.port=18010",
            "--spring.datasource.url=jdbc:mysql://127.0.0.1:13316/campus_office?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&sslMode=REQUIRED");
    }

    @Bean @Primary
    RepairOfficialGateway officialSimulator(ObjectMapper mapper) {
        var env=new StandardEnvironment();
        env.getPropertySources().addFirst(new MapPropertySource("official-simulator",Map.of(
            "CAMPUS_WECHAT_APP_ID","wx0000000000000000",
            "CAMPUS_OFFICIAL_APP_ID",Boolean.getBoolean("campus.isolated-repair-partner")?"wx1111111111111111":"",
            "CAMPUS_OFFICIAL_SECRET","official_local_fake_only","CAMPUS_OFFICIAL_TEMPLATE","pilot_official",
            "CAMPUS_OFFICIAL_TITLE","thing1","CAMPUS_OFFICIAL_TIME","time2",
            "CAMPUS_OFFICIAL_CALLBACK","https://campus.invalid/api/v1/auth/repair-official/callback")));
        return new RepairOfficialGateway(mapper,env,URI.create("http://127.0.0.1:18081"));
    }

    @Bean @Primary
    WxGateway simulator(ObjectMapper mapper) {
        var env=new StandardEnvironment();
        env.getPropertySources().addFirst(new MapPropertySource("simulator",Map.of(
            "CAMPUS_WECHAT_APP_ID","wx0000000000000000","CAMPUS_WECHAT_SECRET","local_fake_value_only",
            "CAMPUS_WECHAT_STATE","trial","CAMPUS_WECHAT_TODO_TEMPLATE","pilot_todo",
            "CAMPUS_WECHAT_PROGRESS_TEMPLATE","pilot_progress","CAMPUS_WECHAT_PROGRESS_TIME","time3")));
        return new WxGateway(mapper,env,URI.create("http://127.0.0.1:18081"));
    }
}
