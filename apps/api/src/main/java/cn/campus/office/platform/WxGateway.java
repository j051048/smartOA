package cn.campus.office.platform;

import java.io.IOException;
import java.net.*;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.JsonNode;
import static cn.campus.office.platform.OfficeError.*;

/** Mini program subscriptions and reusable WeChat HTTP handling. Never log provider URLs or bodies. */
@Component
@Profile("local")
class WxGateway {
    static final List<String> KINDS=List.of("todo","progress");
    record Template(String kind,String templateId) {}
    record Config(boolean enabled,List<Template> templates) {}
    record Layout(String id,String title,String summary,String time) {}
    enum Outcome { SENT, DENIED, RETRY, FAILED, UNKNOWN, STOPPED }
    record Result(Outcome outcome,String reason) {}

    private final ObjectMapper json;
    private final HttpClient client=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3))
        .followRedirects(HttpClient.Redirect.NEVER).build();
    private final String appId,secret,state;
    private final Map<String,Layout> layouts=new LinkedHashMap<>();
    private final URI base;
    private String token;
    private Instant refreshAt=Instant.EPOCH;
    private boolean invalidToken;

    @Autowired
    WxGateway(ObjectMapper mapper,Environment env) {
        this(mapper,env,URI.create("https://api.weixin.qq.com"));
    }

    WxGateway(ObjectMapper mapper,URI base,String appId,String secret,String state) {
        this.json=mapper;
        this.base=base;
        this.appId=appId;
        this.secret=secret;
        this.state=state;
    }

    WxGateway(ObjectMapper mapper,Environment env,URI base) {
        this(mapper,base,env.getProperty("CAMPUS_WECHAT_APP_ID","").strip(),
            env.getProperty("CAMPUS_WECHAT_SECRET","").strip(),env.getProperty("CAMPUS_WECHAT_STATE","formal"));
        if(!enabled() || !Set.of("formal","developer","trial").contains(state)) return;
        for(String kind:KINDS) {
            String key="CAMPUS_WECHAT_"+kind.toUpperCase(Locale.ROOT);
            var layout=new Layout(env.getProperty(key+"_TEMPLATE","").strip(),
                env.getProperty(key+"_TITLE","thing1"),env.getProperty(key+"_SUMMARY","thing2"),
                env.getProperty(key+"_TIME",""));
            if(layout.id.matches("[A-Za-z0-9_-]{10,128}") && layout.title.matches("thing[1-9][0-9]?")
                && layout.summary.matches("thing[1-9][0-9]?") && !layout.title.equals(layout.summary)
                && (layout.time.isEmpty() || layout.time.matches("time[1-9][0-9]?"))) layouts.put(kind,layout);
        }
        if(layouts.size()==2 && template("todo").equals(template("progress"))) layouts.clear();
    }

    String appId() { return appId; }
    boolean enabled() { return appId.matches("wx[a-zA-Z0-9]{16}") && secret.matches("[a-zA-Z0-9_-]{16,128}"); }
    String template(String kind) { return layouts.containsKey(kind)?layouts.get(kind).id:null; }
    Config config() {
        return new Config(enabled(),layouts.keySet().stream().map(k->new Template(k,template(k))).toList());
    }

    private static String encode(String value) { return URLEncoder.encode(value,StandardCharsets.UTF_8); }
    JsonNode call(String path,Object payload) throws IOException {
        var req=HttpRequest.newBuilder(base.resolve(path)).timeout(Duration.ofSeconds(6));
        if(payload!=null) req.header("Content-Type","application/json; charset=utf-8")
            .POST(HttpRequest.BodyPublishers.ofByteArray(json.writeValueAsBytes(payload)));
        try {
            var response=client.send(req.build(),HttpResponse.BodyHandlers.ofByteArray());
            if(response.statusCode()!=200 || response.body().length>65536) throw new IOException();
            var node=json.readTree(response.body());
            if(node==null || !node.isObject()) throw new IOException();
            return node;
        } catch(InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IOException();
        } catch(RuntimeException invalidResponse) { throw new IOException(); }
    }

    String exchange(String code) {
        if(!enabled()) throw new OfficeError(503,"学校尚未开通微信登录，请使用校园账号");
        if(!code.matches("[A-Za-z0-9_-]{6,128}")) throw invalid("微信登录凭证无效，请重试");
        try {
            var node=call("/sns/jscode2session?appid="+encode(appId)+"&secret="+encode(secret)
                +"&js_code="+encode(code)+"&grant_type=authorization_code",null);
            int error=node.has("errcode")?node.path("errcode").asInt(-1):0;
            if(error==40029 || error==40163 || error==40226) throw invalid("微信登录凭证无效或已过期，请重试");
            if(error==45011) throw new OfficeError(429,"微信登录过于频繁，请稍后再试");
            String id=node.path("openid").asString("");
            if(error==0 && id.matches("[A-Za-z0-9_-]{6,128}")) return id;
        } catch(IOException unavailable) { /* Only the public error below crosses this boundary. */ }
        throw new OfficeError(503,"微信登录暂不可用，请稍后再试");
    }

    private synchronized String accessToken() throws IOException {
        if(Instant.now().isBefore(refreshAt)) return token;
        var node=call("/cgi-bin/stable_token",Map.of("appid",appId,"secret",secret,
            "grant_type","client_credential","force_refresh",invalidToken));
        String next=node.path("access_token").asString("");
        int life=node.path("expires_in").asInt(0);
        if(next.isBlank() || life<=0 || node.path("errcode").asInt(0)!=0) throw new IOException();
        token=next;
        invalidToken=false;
        refreshAt=Instant.now().plusSeconds(Math.max(1,Math.min(life,7200)-120));
        return token;
    }

    Result send(java.util.function.Supplier<String> recipient,String kind,long id,String title,String summary,Instant created) {
        var layout=layouts.get(kind);
        if(layout==null) return new Result(Outcome.FAILED,"config");
        var data=new HashMap<String,Object>();
        data.put(layout.title,Map.of("value",title));
        data.put(layout.summary,Map.of("value",summary));
        if(!layout.time.isEmpty()) data.put(layout.time,Map.of("value",DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
            .withZone(AnnouncementRules.ZONE).format(created)));
        return deliver(recipient,false,openId->Map.of("touser",openId,"template_id",layout.id,
            "page","pages/messages/index?id="+id,"miniprogram_state",state,"lang","zh_CN","data",data));
    }

    Result deliver(java.util.function.Supplier<String> recipient,boolean official,java.util.function.Function<String,Object> body) {
        String key;
        try { key=accessToken(); }
        catch(IOException unavailable) { return new Result(Outcome.RETRY,"token"); }
        String openId=recipient.get();
        if(openId==null) return new Result(Outcome.STOPPED,"withdrawn");
        try {
            var route=official?"template":"subscribe";
            var response=call("/cgi-bin/message/"+route+"/send?access_token="+encode(key),body.apply(openId));
            var error=response.path("errcode");
            if(!error.isIntegralNumber()) return new Result(Outcome.UNKNOWN,"invalid_response");
            int code=error.asInt();
            if(code==40001 || code==40014 || code==42001) {
                synchronized(this) {
                    if(key.equals(token)) { refreshAt=Instant.EPOCH; invalidToken=true; }
                }
                return new Result(Outcome.RETRY,"wx_"+code);
            }
            return switch(code) {
                case 0 -> new Result(Outcome.SENT,null);
                case 43101 -> new Result(Outcome.DENIED,"wx_43101");
                case 43004 -> new Result(official?Outcome.DENIED:Outcome.FAILED,"wx_43004");
                case -1 -> new Result(Outcome.RETRY,"wx_busy");
                default -> new Result(Outcome.FAILED,"wx_"+code);
            };
        } catch(IOException uncertain) { return new Result(Outcome.UNKNOWN,"unconfirmed"); }
    }
}
