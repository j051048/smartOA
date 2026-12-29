package cn.campus.office.platform;

import java.io.IOException;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.function.Supplier;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;
import static cn.campus.office.platform.OfficeError.*;

/** The official account has its own AppID, access token and OpenID namespace. */
@Component @Profile("local")
class RepairOfficialGateway {
    static final String CALLBACK="/api/v1/auth/repair-official/callback";
    private final WxGateway http;
    private final String secret,callback,mini,template,title,time;

    @Autowired
    RepairOfficialGateway(ObjectMapper mapper,Environment env) {
        this(mapper,env,URI.create("https://api.weixin.qq.com"));
    }
    RepairOfficialGateway(ObjectMapper mapper,Environment env,URI base) {
        secret=env.getProperty("CAMPUS_OFFICIAL_SECRET","").strip();
        http=new WxGateway(mapper,base,env.getProperty("CAMPUS_OFFICIAL_APP_ID","").strip(),secret,"formal");
        callback=env.getProperty("CAMPUS_OFFICIAL_CALLBACK","").strip();
        mini=env.getProperty("CAMPUS_WECHAT_APP_ID","").strip();
        template=env.getProperty("CAMPUS_OFFICIAL_TEMPLATE","").strip();
        title=env.getProperty("CAMPUS_OFFICIAL_TITLE","thing1");
        time=env.getProperty("CAMPUS_OFFICIAL_TIME","time2");
    }
    String appId() { return http.appId(); }
    String template() { return template; }
    boolean enabled() {
        if(!http.enabled() || !mini.matches("wx[A-Za-z0-9]{16}") || mini.equals(appId())
            || !template.matches("[A-Za-z0-9_-]{10,128}") || !title.matches("thing[1-9][0-9]?")
            || !time.matches("time[1-9][0-9]?")) return false;
        try {
            var url=URI.create(callback);
            return "https".equals(url.getScheme()) && url.getHost()!=null && url.getUserInfo()==null
                && url.getQuery()==null && url.getFragment()==null && CALLBACK.equals(url.getRawPath());
        } catch(IllegalArgumentException bad) { return false; }
    }
    void requireEnabled() {
        if(!enabled()) throw new OfficeError(503,"服务号暂未配置，请使用站内待办");
    }
    String authorize(String state) {
        requireEnabled();
        return "https://open.weixin.qq.com/connect/oauth2/authorize?appid="+appId()
            +"&redirect_uri="+URLEncoder.encode(callback,StandardCharsets.UTF_8)
            +"&response_type=code&scope=snsapi_base&state="+state+"#wechat_redirect";
    }
    String exchange(String code) {
        requireEnabled();
        if(code==null || !code.matches("[A-Za-z0-9_-]{6,128}")) throw invalid("授权已取消，请重新发起");
        try {
            var result=http.call("/sns/oauth2/access_token?appid="+appId()+"&secret="+secret
                +"&code="+code+"&grant_type=authorization_code",null);
            var error=result.path("errcode");
            int value=error.isMissingNode()?0:error.asInt(-1);
            if(value==40029 || value==40163) throw invalid("授权已失效，请重新发起");
            String openId=result.path("openid").asString("");
            if(value==0 && openId.matches("[A-Za-z0-9_-]{6,128}")) return openId;
        } catch(IOException unavailable) { /* provider error details are never returned to browsers */ }
        throw new OfficeError(503,"微信服务号暂不可用，请稍后重新发起");
    }

    WxGateway.Result send(Supplier<String> recipient,long repair,int assignment,String label,Instant created) {
        if(!enabled()) return new WxGateway.Result(WxGateway.Outcome.STOPPED,"config");
        String path="pages/repair/index?id="+repair+"&assignment="+assignment;
        String stamp=DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(AnnouncementRules.ZONE).format(created);
        // No trade details, names, contact information or authorization token in the template or deep link.
        return http.deliver(recipient,true,id->Map.of("touser",id,"template_id",template,
            "miniprogram",Map.of("appid",mini,"pagepath",path),
            "data",Map.of(title,Map.of("value",label),time,Map.of("value",stamp))));
    }
}
