package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.util.*;
import cn.campus.office.ai.CampusAiGateway;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import static cn.campus.office.platform.OfficeError.*;

/** Immutable revisions. Credentials, endpoints and the list of allowed models belong to the runtime. */
@Service @Profile("local")
class ModelSettings {
    static final List<String> SCENES=List.of("guide","contract","voucher","supplement");
    static final List<String> SLOTS=List.of("default","a","b","c");
    record Provider(String slot,String name,String model,boolean enabled,long inputPrice,long outputPrice) {}
    record Route(String scene,String slot,boolean enabled) {}
    record Policy(Long monthlyCents,List<Provider> providers,List<Route> routes) {
        Provider bySlot(String slot) {
            return providers.stream().filter(p->p.slot.equals(slot)).findFirst().orElseThrow(()->invalid("请选择已添加的供应商"));
        }
    }
    record Revision(long version,Policy policy) {}
    record Slot(String code,String host,boolean configured,List<String> models) {}
    record RouteView(String scene,String slot,boolean enabled,boolean permitted) {}
    record Change(String actor,String reason,String createdAt,long version) {}
    record Config(long version,boolean enabled,String month,Long monthlyCents,String spent,String reserved,
                  List<Slot> slots,List<Provider> providers,List<RouteView> routes,List<Change> history,
                  boolean companyManaged,boolean licensed) {}
    record Binding(long version,Provider provider,String engine,Long monthlyCents) {}

    private final OfficeStore store;
    private final CampusAiGateway gateway;
    private final ObjectMapper mapper;
    private final Set<String> permitted;
    private final Map<String,String> fingerprints=new HashMap<>();
    private final boolean legacyDefault;

    ModelSettings(OfficeStore store,CampusAiGateway gateway,ObjectMapper mapper,Environment environment) {
        this.store=store; this.gateway=gateway; this.mapper=mapper;
        permitted=new HashSet<>(Arrays.asList(environment.getProperty("CAMPUS_AI_SCENES",String.join(",",SCENES)).split(",")));
        legacyDefault=!companyManaged() && !environment.matchesProfiles("demo")
            && "1".equals(environment.getProperty("CAMPUS_AI_LEGACY_DEFAULT","0"));
        for(String code:SLOTS) {
            String prefix="CAMPUS_AI_"+(code.equals("default")?"":code.toUpperCase(Locale.ROOT)+"_");
            fingerprints.put(code,digest(environment.getProperty(companyManaged()?"CAMPUS_COMPANY_AI_URL":prefix+"BASE_URL","")));
        }
    }
    static String digest(String text) {
        return HexFormat.of().formatHex(OfficeStore.digest(text.getBytes(StandardCharsets.UTF_8)));
    }
    static void requireAdmin(OfficeStore.Account actor) {
        if(!actor.enabled() || !actor.has("super_admin")) throw forbidden();
    }
    Revision current() {
        var stored=store.db.query("""
            SELECT version_no,policy_json FROM campus_model_policy WHERE school_id=1 ORDER BY version_no DESC LIMIT 1
            """,(r,n)->new Revision(r.getLong(1),mapper.readValue(r.getString(2),Policy.class)));
        if(companyManaged()) {
            // Do not transfer permission for an older, locally chosen vendor to a new endpoint.
            var prior=stored.isEmpty()?null:stored.getFirst();
            if(prior!=null && prior.policy.monthlyCents==null && prior.policy.providers.equals(List.of(COMPANY)))return prior;
            return new Revision(prior==null?1:prior.version,companyPolicy(Map.of()));
        }
        if(!stored.isEmpty()) return stored.getFirst();
        return initial(legacyDefault,gateway.models("default"));
    }
    private static final Provider COMPANY=new Provider("default","中合众 AI 服务","company",true,0,0);
    boolean companyManaged(){return gateway.companyManaged();}
    static Policy companyPolicy(Map<String,Boolean> switches){
        return new Policy(null,List.of(COMPANY),SCENES.stream()
            .map(s->new Route(s,"default",switches.getOrDefault(s,false))).toList());
    }
    static Policy companySwitches(Fields f,Set<String> allowed){
        var switches=new LinkedHashMap<String,Boolean>();
        for(var row:f.list("routes",SCENES.size())){
            var toggle=fields(row,"scene","enabled");
            var scene=toggle.text("scene",16);
            boolean enabled=toggle.flag("enabled");
            if(!SCENES.contains(scene)||switches.put(scene,enabled)!=null)throw invalid("场景无效或重复");
            if(enabled&&!allowed.contains(scene))throw forbidden();
        }
        if(switches.size()!=SCENES.size())throw invalid("请配置全部业务场景");
        return companyPolicy(switches);
    }
    private boolean licensed(java.time.LocalDate month){
        return store.count("SELECT COUNT(*) FROM campus_license_grant WHERE school_id=1 AND month_start=? AND kind='plan'",month)>0;
    }
    static Revision initial(boolean legacyDefault,List<String> models) {
        String model=models.stream().filter(m->m!=null && !m.isBlank()).findFirst().orElse("");
        boolean enabled=legacyDefault;
        return new Revision(1,new Policy(null,List.of(new Provider("default","默认供应商",model,enabled,0,0)),
            SCENES.stream().map(s->new Route(s,"default",enabled)).toList()));
    }
    // A configured provider alone is not permission to route: both scene and provider must be enabled.
    static Route routable(Policy policy,String scene) {
        return policy.routes.stream().filter(r->r.scene.equals(scene) && r.enabled)
            .filter(r->policy.providers.stream().anyMatch(p->p.slot.equals(r.slot) && p.enabled && !p.model.isBlank()))
            .findFirst().orElse(null);
    }
    // Local switches only. Do not probe the upstream, allocate points or expose the provider configuration.
    record Readiness(String state,int scenes) {}
    Readiness readiness() {
        if(!gateway.enabled())return new Readiness("off",0);
        try {
            if(companyManaged()&&!licensed(AnnouncementRules.today().withDayOfMonth(1)))
                return new Readiness("unlicensed",0);
            var rev=current();
            int count=0;
            for(var scene:SCENES) {
                var r=routable(rev.policy,scene);
                if(permitted.contains(scene) && r!=null && bind(rev,r.slot)!=null)count++;
            }
            return new Readiness(companyManaged()?"company":"local",count);
        } catch(RuntimeException unavailable) {
            // A malformed optional model policy must not block the core onboarding report.
            return new Readiness("unknown",0);
        }
    }
    Binding route(String scene) {
        if(!gateway.enabled() || !permitted.contains(scene)) return null;
        if(companyManaged() && !licensed(AnnouncementRules.today().withDayOfMonth(1)))return null;
        var revision=current();
        var route=routable(revision.policy,scene);
        if(route==null) return null;
        return bind(revision,route.slot);
    }
    Binding bind(Revision revision,String slot) {
        var provider=revision.policy.bySlot(slot);
        if(companyManaged()&&!provider.equals(COMPANY))return null;
        if(!gateway.enabled() || !provider.enabled || !gateway.models(slot).contains(provider.model)) return null;
        // A tariff, label or unrelated scene edit must not invalidate a paid result.
        String engine=digest("advice-v3/"+slot+"/"+fingerprints.get(slot)+"/"+provider.model);
        return new Binding(revision.version,provider,engine,revision.policy.monthlyCents);
    }
    Config view(OfficeStore.Account actor) {
        requireAdmin(actor);
        var rev=current();
        var month=AnnouncementRules.today().withDayOfMonth(1);
        boolean managed=companyManaged();
        var meter=managed?null:ModelMeter.balance(store.db,month);
        var history=store.db.query("""
            SELECT u.display_name,m.reason,m.created_at,m.version_no FROM campus_model_policy m
            JOIN campus_user u ON u.school_id=m.school_id AND u.id=m.actor_id
            WHERE m.school_id=1 ORDER BY m.version_no DESC LIMIT 20
            """,(r,n)->new Change(r.getString(1),r.getString(2),r.getTimestamp(3).toInstant().toString(),r.getLong(4)));
        return new Config(rev.version,gateway.enabled(),month.toString().substring(0,7),rev.policy.monthlyCents,
            managed?"0":ModelMeter.yuan(meter.spent()),managed?"0":ModelMeter.yuan(meter.reserved()),
            gateway.slots().stream().filter(s->!managed||s.code().equals("default"))
                .map(s->new Slot(s.code(),managed?"":s.host(),s.configured(),gateway.models(s.code()))).toList(),
            rev.policy.providers,rev.policy.routes.stream().map(r->new RouteView(r.scene,r.slot,r.enabled,
                gateway.enabled() && permitted.contains(r.scene))).toList(),history,managed,managed&&licensed(month));
    }

    static long integer(Object value) {
        if(value instanceof Integer || value instanceof Long) {
            long n=((Number)value).longValue();
            if(n>=0 && n<=100_000_000L) return n;
        }
        throw invalid("金额和单价必须以分为单位，范围为 0 至 100 万元");
    }
    @SuppressWarnings("unchecked")
    private static Fields fields(Object row,String... allowed) {
        if(!(row instanceof Map<?,?>)) throw invalid("请核对模型设置");
        return new Fields((Map<String,Object>)row).only(allowed);
    }
    Policy parse(Fields fields,Policy previous) {
        if(!fields.data().containsKey("monthlyCents")) throw invalid("请设置预算或明确选择不限额");
        var budget=fields.data().get("monthlyCents");
        var providers=new LinkedHashMap<String,Provider>();
        var names=new HashSet<String>();
        var rows=fields.list("providers",SLOTS.size());
        for(var row:rows) {
            var f=fields(row,"slot","name","model","enabled","inputPrice","outputPrice");
            var slot=f.text("slot",16);
            var name=f.text("name",40);
            if(!SLOTS.contains(slot) || providers.containsKey(slot) || !names.add(name) || name.matches("(?s).*\\p{Cntrl}.*"))
                throw invalid("供应商名称及服务端连接不可重复，请核对配置");
            if(!(f.data().get("model") instanceof String model)) throw invalid("请选择模型");
            var enabled=f.flag("enabled");
            if(!gateway.models(slot).contains(model)) {
                var old=previous.providers.stream().filter(p->p.slot.equals(slot)).findFirst().orElse(null);
                if(old==null || !old.model.equals(model) || enabled && !old.enabled)
                    throw invalid("该连接或模型未获服务端授权");
            }
            var p=new Provider(slot,name,model,enabled,integer(f.data().get("inputPrice")),integer(f.data().get("outputPrice")));
            providers.put(slot,p);
        }
        var routes=new LinkedHashMap<String,Route>();
        for(var row:fields.list("routes",SCENES.size())) {
            var f=fields(row,"scene","slot","enabled");
            var scene=f.text("scene",16);
            var slot=f.text("slot",16);
            if(!SCENES.contains(scene) || routes.containsKey(scene) || !providers.containsKey(slot))
                throw invalid("每个业务场景须绑定一个已添加的供应商");
            routes.put(scene,new Route(scene,slot,f.flag("enabled")));
        }
        if(routes.size()!=SCENES.size()) throw invalid("请配置全部业务场景");
        return new Policy(budget==null?null:integer(budget),List.copyOf(providers.values()),SCENES.stream().map(routes::get).toList());
    }
    record ChangeSet(Revision before,Policy policy,String reason) {}
    record Reference(String scene,String slot,String model) {}

    boolean permitted(String scene) { return gateway.enabled() && permitted.contains(scene); }
    boolean authorized(Provider p) { return gateway.models(p.slot).contains(p.model); }

    // Temporarily disabling a route cannot turn a model switch into a fresh installation.
    Map<String,Provider> references(Revision current) {
        var found=new LinkedHashMap<String,Provider>();
        addActive(current.policy,found);
        long prior=current.version;
        while(found.size()<SCENES.size() && prior>1) {
            var page=store.db.query("""
                SELECT version_no,policy_json FROM campus_model_policy
                WHERE school_id=1 AND version_no<? ORDER BY version_no DESC LIMIT 32
                """,(r,n)->new Revision(r.getLong(1),mapper.readValue(r.getString(2),Policy.class)),prior);
            if(page.isEmpty()) break;
            for(var rev:page) addActive(rev.policy,found);
            prior=page.getLast().version;
        }
        // When the global switch is off, keep the last references to prevent pre-staging
        // an untested model change. Only the deployment allowlist can retire an old ID.
        if(gateway.enabled()) found.values().removeIf(p->!authorized(p));
        return found;
    }
    static void addActive(Policy policy,Map<String,Provider> found) {
        for(var route:policy.routes) {
            var p=policy.bySlot(route.slot);
            if(route.enabled && p.enabled && !p.model.isBlank()) found.putIfAbsent(route.scene,p);
        }
    }
    static boolean same(Provider a,Provider b) { return a.slot.equals(b.slot) && a.model.equals(b.model); }
    static Map<String,Provider> changes(Map<String,Provider> refs,Policy policy) {
        var changed=new LinkedHashMap<String,Provider>();
        addActive(policy,changed);
        changed.entrySet().removeIf(e->!refs.containsKey(e.getKey()) || same(e.getValue(),refs.get(e.getKey())));
        return changed;
    }
    ChangeSet draft(OfficeStore.Account actor,Map<String,Object> body) {
        requireAdmin(actor);
        var f=new Fields(body).only("version","monthlyCents","providers","routes","reason");
        var rev=current();
        if(f.id("version")!=rev.version) throw conflict("配置已更新，请刷新后重新核对");
        String reason=f.text("reason",160);
        var policy=parse(f,rev.policy);
        return new ChangeSet(rev,policy,reason);
    }
    Config save(OfficeStore.Account actor,Map<String,Object> body) {
        if(companyManaged()){
            requireAdmin(actor);
            var fields=new Fields(body).only("version","routes","reason");
            var rev=current();
            if(fields.id("version")!=rev.version)throw conflict("配置已更新，请刷新后重新核对");
            var policy=companySwitches(fields,gateway.enabled()&&!gateway.models("default").isEmpty()?permitted:Set.of());
            return apply(actor,new ChangeSet(rev,policy,fields.text("reason",160)));
        }
        var change=draft(actor,body);
        if(!changes(references(change.before),change.policy).isEmpty())
            throw conflict("切换在用模型须先完成升级评测");
        return apply(actor,change);
    }
    private void insert(long actor,long version,Policy policy,String reason) {
        store.db.update("""
            INSERT INTO campus_model_policy(school_id,version_no,actor_id,policy_json,reason) VALUES(1,?,?,?,?)
            """,version,actor,mapper.writeValueAsString(policy),reason);
    }
    Config apply(OfficeStore.Account actor,ChangeSet change) {
        requireAdmin(actor);
        if(companyManaged()&&(!change.policy.providers.equals(List.of(COMPANY))||change.policy.monthlyCents!=null))throw forbidden();
        var rev=current();
        if(!change.before.equals(rev)) throw conflict("配置已更新，请刷新后重新核对");
        if(!change.policy.equals(rev.policy)) {
            if(rev.version==1) insert(actor.id(),1,rev.policy,"首次调整前的部署配置");
            long next=rev.version+1;
            insert(actor.id(),next,change.policy,change.reason);
            store.audit(actor.id(),"model_policy",next);
        }
        return view(actor);
    }
}
