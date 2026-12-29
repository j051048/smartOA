package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

/** The login owns the binding. Names, kind and account status always come from the directory. */
@RestController
@Profile("local")
@RequestMapping("/api/v1/repairs/providers")
class RepairProviders {
    private final OfficeStore store;
    RepairProviders(OfficeStore store) { this.store=store; }
    record Provider(long id,String name,String kind,String company,String contact,String phone,
                    String expiresOn,boolean enabled,boolean available) {}
    private record Binding(Provider provider, long version) {}
    static LocalDate today() { return LocalDate.now(ZoneId.of("Asia/Shanghai")); }

    private static final String PEOPLE="""
        SELECT u.id,u.display_name,u.enabled AS active,
            IF(g.role_code='vendor','external','internal') AS kind,
            COALESCE(p.company,'') company,COALESCE(p.contact,'') contact,COALESCE(p.phone,'') phone,
            p.expires_on,p.enabled,p.binding_version
        FROM campus_user u
        JOIN campus_role_grant g ON g.school_id=u.school_id AND g.user_id=u.id AND g.unit_id=u.home_unit_id
        LEFT JOIN campus_repair_provider p ON p.school_id=u.school_id AND p.user_id=u.id
            AND p.kind=IF(g.role_code='vendor','external','internal')
        WHERE u.school_id=1 AND g.role_code IN ('repairer','vendor')
        """;
    private List<Binding> find(Long id) {
        var now=today();
        return store.db.query(PEOPLE+(id==null ? " ORDER BY u.id" : " AND u.id=?"),(r,n)->{
            var expires=r.getObject("expires_on",LocalDate.class);
            var kind=r.getString("kind");
            var enabled=r.getBoolean("enabled");
            var provider=new Provider(r.getLong("id"),r.getString("display_name"),kind,
                r.getString("company"),r.getString("contact"),r.getString("phone"),
                expires==null?"":expires.toString(),enabled,
                isAvailable(r.getBoolean("active"),enabled,kind,expires,now));
            return new Binding(provider,r.getLong("binding_version"));
        },id==null ? new Object[0] : new Object[]{id});
    }
    static boolean isAvailable(boolean active,boolean enabled,String kind,LocalDate expires,LocalDate now) {
        return active && enabled && (expires==null ? "internal".equals(kind) : !expires.isBefore(now));
    }
    private Binding binding(long id) {
        return find(id).stream().findFirst().orElseThrow(()->invalid("请选择有效的维修账号"));
    }
    Provider get(long userId) { return binding(userId).provider; }
    long activeVersion(long userId) {
        return find(userId).stream().filter(b->b.provider.available).mapToLong(Binding::version).findFirst().orElse(0);
    }
    long bindingVersion(long userId) {
        var b=binding(userId);
        if(!b.provider.available) throw conflict("该维修人员当前不可接单，请重新选择");
        return b.version;
    }
    private static void requireManager(OfficeStore.Account actor) {
        if(!actor.has("administrator") && !actor.has("super_admin")) throw forbidden();
    }
    @GetMapping
    public List<Provider> list(@AuthenticationPrincipal Ticket ticket) {
        requireManager(ticket.user());
        return find(null).stream().map(Binding::provider).toList();
    }

    record ProfileInput(String company,String contact,String phone,LocalDate expires,boolean enabled) {
        static ProfileInput parse(Map<String,Object> body,String kind,LocalDate today) {
            var fields=new Fields(body).only("company","contact","phone","expiresOn","enabled");
            boolean enabled=fields.flag("enabled"), contracted=enabled && kind.equals("external");
            String company=fields.text("company",100,contracted), contact=fields.text("contact",60,enabled);
            String phone=fields.text("phone",32,enabled);
            if(!phone.isEmpty() && (!phone.matches("[0-9+() -]{5,32}") || phone.replaceAll("[^0-9]","").length()<5))
                throw invalid("请填写有效联系电话，至少 5 位数字");
            String date=fields.text("expiresOn",10,contracted);
            LocalDate expires=null;
            if(!date.isEmpty()) {
                try { expires=LocalDate.parse(date); }
                catch(DateTimeException error) { throw invalid("请填写有效的到期日期"); }
                if(expires.getYear()<1000 || enabled && expires.isBefore(today))
                    throw invalid("请核对到期日期，启用时须在今天或之后");
            }
            return new ProfileInput(company,contact,phone,expires,enabled);
        }
    }
    @PostMapping("/{id}") @Transactional
    public Provider save(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,
                         @RequestBody Map<String,Object> body) {
        // Exclusive school lock serializes changes against assignments and role edits.
        var actor=store.writing(ticket.token(),true);
        requireManager(actor);
        var prior=get(id);
        var next=ProfileInput.parse(body,prior.kind,today());
        if(next.enabled && !store.user(id).enabled()) throw conflict("请先启用该维修账号");
        boolean revoke=prior.enabled && (!next.enabled || !prior.available ||
            ("external".equals(prior.kind) && !prior.company.equals(next.company)));
        persist(store,id,prior.kind,next,revoke);
        store.audit(actor.id(),next.enabled?"repair_provider_saved":"repair_provider_revoked",id);
        return get(id);
    }

    static void persist(OfficeStore store,long id,String kind,ProfileInput data,boolean revoke) {
        if(revoke) RepairOfficial.revoke(store,id);
        store.db.update("""
            INSERT INTO campus_repair_provider(school_id,user_id,kind,company,contact,phone,expires_on,enabled)
            VALUES (1,?,?,?,?,?,?,?) AS incoming
            ON DUPLICATE KEY UPDATE kind=incoming.kind,company=incoming.company,contact=incoming.contact,
              phone=incoming.phone,expires_on=incoming.expires_on,enabled=incoming.enabled,
              binding_version=campus_repair_provider.binding_version+?
            """,id,kind,data.company,data.contact,data.phone,data.expires,data.enabled,revoke?1:0);
    }
}
