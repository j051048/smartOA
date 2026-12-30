package cn.campus.office.platform;

import java.math.BigDecimal;
import java.net.URI;
import java.net.http.*;
import java.time.*;
import java.time.format.DateTimeFormatterBuilder;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Function;
import java.util.regex.Pattern;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.Environment;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import tools.jackson.core.StreamReadConstraints;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.core.json.JsonFactory;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

/** School-owned relay. No company credentials, staff identities or business documents in the browser protocol. */
@RestController @Profile("local")
@RequestMapping("/api/v1/admin/service")
class SchoolServiceApi implements AutoCloseable {
    record Message(String side,String text,String createdAt) {}
    record Issue(long id,String title,String priority,String state,long version,String createdAt,String updatedAt,
                 int rating,String comment,List<Message> messages) {}
    record Grant(long id,long ticket,String title,String requester,String operator,String scope,int minutes,String reason,
                 String state,String decisionNote,String createdAt,String expiresAt,String startsAt,String endsAt,
                 String dispatchId,String release,long sequence,String mode) {}
    record Renewal(String toMonth,int daysLeft,String stage) {}
    record Balance(String month,String quota,String available,String observedAt,boolean low) {
        Map<String,String> summary() {
            return Map.of("month",month,"quota",quota,"available",available,"observedAt",observedAt);
        }
    }
    record Board(String schoolCode,String now,String month,int page,int size,long total,List<Issue> tickets,
                 List<Grant> grants,List<Renewal> renewals,Balance points) {}
    record Status(boolean configured,boolean connected,Board board,Balance balance) {}
    record Ack(boolean ok,long id) {}

    private final OfficeStore store;
    private final SchoolPoints points;
    private final TransactionTemplate tx;
    private final URI endpoint;
    private final String key,school;
    private final HttpClient client;
    private final AtomicBoolean reporting=new AtomicBoolean();
    private static final JsonMapper JSON=JsonMapper.builder(JsonFactory.builder()
        .streamReadConstraints(StreamReadConstraints.builder().maxNestingDepth(12)
            .maxStringLength(8192).maxNameLength(64).maxNumberLength(32).build()).build())
        .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
        .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS,DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES,
            DeserializationFeature.FAIL_ON_MISSING_CREATOR_PROPERTIES)
        .build();
    private static final Pattern SECRETS=Pattern.compile(
        "(?i)sk[_-](?:svc_|ops_|oa_|[\\w-]{12,})|bearer\\s|webhook/send\\?key=|-----BEGIN[^\\n]*PRIVATE KEY|"
        +"(?:password|secret|token|api[_-]?key|口令|密码|密钥)\\s*[:=：]\\s*\\S|[\\p{Cntrl}&&[^\\n\\t]]|"
        +"[\\x{202a}-\\x{202e}\\x{2066}-\\x{2069}]");

    SchoolServiceApi(OfficeStore store,SchoolPoints points,TransactionTemplate tx,Environment env) {
        this.store=store;
        this.points=points;
        this.tx=tx;
        school=env.getProperty("CAMPUS_SCHOOL_CODE","");
        key=env.getProperty("CAMPUS_SERVICE_KEY","");
        String url=env.getProperty("CAMPUS_SERVICE_URL","");
        if(url.isEmpty() && key.isEmpty()) {
            endpoint=null;
            client=null;
            return;
        }
        if(!env.matchesProfiles("school") || env.matchesProfiles("demo") || !school.matches("[a-z][a-z0-9_]{2,31}")
            || !key.matches("sk_svc_[A-Za-z0-9_-]{43}"))
            throw new IllegalStateException("Check the school customer service configuration.");
        endpoint=endpoint(url);
        client=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4))
            .followRedirects(HttpClient.Redirect.NEVER).proxy(HttpClient.Builder.NO_PROXY).build();
    }

    static URI endpoint(String root) {
        if(root.length()<=512 && root.matches("https://[a-zA-Z0-9.:\\[\\]-]+/service/v1/?")) {
            try {
                var uri=URI.create(root.replaceFirst("/$","")+"/school");
                if(uri.getHost()!=null && !uri.getRawAuthority().endsWith(":")
                    && uri.getPort()!=0 && uri.getPort()<=65535) return uri;
            } catch(IllegalArgumentException ignored) { }
        }
        throw new IllegalStateException("CAMPUS_SERVICE_URL must use HTTPS and end in /service/v1.");
    }

    @Override public void close() { if(client!=null) client.close(); }

    static Balance balance(SchoolPoints.ServiceBalance snapshot,Instant now) {
        if(snapshot==null || !YearMonth.from(now.atZone(AnnouncementRules.ZONE)).equals(snapshot.month())) return null;
        long quota=snapshot.quota();
        String available=snapshot.available();
        String stamp=new DateTimeFormatterBuilder().appendInstant(3).toFormatter().format(now);
        return new Balance(snapshot.month().toString(),Long.toString(quota),available,stamp,
            new BigDecimal(available).movePointRight(1).compareTo(BigDecimal.valueOf(quota))<=0);
    }

    static void report(Balance local,Function<Map<String,Object>,Ack> send) {
        if(local==null)return;
        var body=new LinkedHashMap<String,Object>();
        body.put("action","balance");
        body.put("points",local.summary());
        var ack=send.apply(body);
        if(!ack.ok() || ack.id()!=1)throw unavailable();
    }

    // The school scheduler also runs approvals and OCR. Never block it for a company round trip.
    @Scheduled(initialDelay=5,fixedDelay=30,timeUnit=TimeUnit.MINUTES)
    public void syncBalance() {
        if(client==null || !reporting.compareAndSet(false,true))return;
        try {
            Thread.startVirtualThread(()->{
                try {
                    report(balance(points.serviceBalance(),Instant.now()),body->call(body,Ack.class));
                } catch(RuntimeException failure) {
                    LoggerFactory.getLogger(SchoolServiceApi.class).warn("event=customer_service_balance_sync_failed");
                } finally { reporting.set(false); }
            });
        } catch(RuntimeException unavailable) { reporting.set(false); }
    }

    @GetMapping
    public Status view(@AuthenticationPrincipal Ticket ticket,@RequestParam(defaultValue="1") int page) {
        SchoolPoints.requireRoot(ticket.user());
        if(page<1 || page>1_000_000) throw invalid("页码超出范围");
        var local=balance(points.serviceBalance(),Instant.now());
        if(client==null) return new Status(false,false,null,local);
        var data=new LinkedHashMap<String,Object>();
        data.put("action","view");
        data.put("page",page);
        if(local!=null) data.put("points",local.summary());
        try {
            var board=call(data,Board.class);
            if(!school.equals(board.schoolCode()) || board.size()!=8 || board.page()!=page || board.total()<0 ||
                board.tickets()==null || board.tickets().size()>8 || board.grants()==null ||
                board.grants().size()>50 || board.renewals()==null || board.tickets().stream()
                    .anyMatch(i->i==null || i.messages()==null || i.messages().size()>25)) throw unavailable();
            return new Status(true,true,board,local);
        } catch(OfficeError ignored) {
            // A network failure must not hide the local balance or be mistaken for an empty queue.
            return new Status(true,false,null,local);
        }
    }

    @PostMapping
    public Ack write(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        SchoolPoints.requireRoot(ticket.user());
        var data=command(body);
        if(client==null) throw new OfficeError(503,"尚未接入客户服务，请联系交付人员");
        String action=(String)data.get("action");
        // Commit the authorization record before egress. Never hold the directory lock during network I/O.
        long actor=tx.execute(status->{
            var current=store.writing(ticket.token(),false);
            SchoolPoints.requireRoot(current);
            store.audit(current.id(),"service_attempt_"+action,(Long)data.getOrDefault("id",0L));
            return current.id();
        });
        var ack=call(data,Ack.class);
        if(!ack.ok() || ack.id()<=0 || data.containsKey("id") && !Objects.equals(data.get("id"),ack.id()))
            throw unavailable();
        store.audit(actor,"service_"+action,ack.id());
        return ack;
    }

    static Map<String,Object> command(Map<String,Object> input) {
        var f=new Fields(input);
        var out=new LinkedHashMap<String,Object>();
        String action=f.text("action",12);
        String requestId=f.text("requestId",36);
        if(!requestId.matches("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"))
            throw invalid("请使用有效的请求编号");
        out.put("action",action);
        out.put("requestId",requestId);
        switch(action) {
            case "create" -> {
                f.only("action","requestId","priority","title","text");
                String priority=f.text("priority",8);
                if(!Set.of("normal","high").contains(priority)) throw invalid("请检查工单优先级");
                out.put("priority",priority);
                String title=f.text("title",100);
                if(title.contains("\n") || title.contains("\t")) throw invalid("工单标题应为单行");
                out.put("title",title);
                out.put("text",f.text("text",500));
            }
            case "reply","rate" -> {
                out.put("id",f.id("id"));
                out.put("version",f.id("version"));
                if(action.equals("rate")) {
                    f.only("action","requestId","id","version","rating","comment");
                    long rating=f.id("rating");
                    if(rating>5) throw invalid("请选择 1 至 5 分");
                    out.put("rating",rating);
                    out.put("comment",f.text("comment",240,false));
                } else {
                    f.only("action","requestId","id","version","text");
                    out.put("text",f.text("text",500));
                }
            }
            case "approve","deny","revoke" -> {
                out.put("id",f.id("id"));
                out.put("note",f.text("note",240));
                if(action.equals("approve")) {
                    f.only("action","requestId","id","note","startsAt");
                    if(!(input.get("startsAt") instanceof String time))
                        throw invalid("请明确选择立即开始或预约时间");
                    if(!time.isEmpty()) {
                        try {
                            if(!time.matches("\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z"))
                                throw invalid("请选择有效的开始时间");
                            Instant.parse(time);
                        } catch(DateTimeException e) { throw invalid("请选择有效的开始时间"); }
                    }
                    // The company checks the seven-day window after replay detection.
                    out.put("startsAt",time);
                } else f.only("action","requestId","id","note");
            }
            default -> throw invalid("不支持该操作");
        }
        if(out.values().stream().anyMatch(v->v instanceof String s && SECRETS.matcher(s).find()))
            throw invalid("请移除密钥、密码、访问令牌或特殊控制字符");
        return out;
    }

    static OfficeError unavailable() { return new OfficeError(503,"客户服务暂不可用，请稍后重试或刷新确认进度"); }

    private <T> T call(Map<String,Object> data,Class<T> type) {
        data.put("schoolCode",school);
        try {
            var request=HttpRequest.newBuilder(endpoint).timeout(Duration.ofSeconds(9))
                .header("Content-Type","application/json").header("Accept","application/json")
                .header("Authorization","Bearer "+key)
                .POST(HttpRequest.BodyPublishers.ofByteArray(JSON.writeValueAsBytes(data))).build();
            var response=client.send(request,HttpResponse.BodyHandlers.limiting(HttpResponse.BodyHandlers.ofByteArray(),2*1024*1024));
            if(response.statusCode()!=200) throw switch(response.statusCode()) {
                case 400 -> invalid("请检查内容、敏感信息和操作时间，预约须在未来 7 天内");
                case 404 -> missing();
                case 409 -> conflict("状态已变更、操作已过期或请求编号冲突，请刷新核实");
                case 429 -> new OfficeError(429,"操作频繁，请稍后再试");
                case 401,403 -> new OfficeError(503,"客户服务认证未通过，请联系交付人员核对学校配置");
                default -> unavailable();
            };
            if(response.body().length==0 || new String(response.body(),java.nio.charset.StandardCharsets.UTF_8).contains(key))
                throw unavailable();
            return Objects.requireNonNull(JSON.readValue(response.body(),type));
        } catch(OfficeError safe) { throw safe; }
        catch(InterruptedException e) { Thread.currentThread().interrupt(); throw unavailable(); }
        catch(Exception e) { throw unavailable(); }
    }
}
