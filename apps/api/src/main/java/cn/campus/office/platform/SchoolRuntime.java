package cn.campus.office.platform;

import cn.campus.office.reimbursement.MaterialPolicy;
import java.util.*;
import java.util.function.Function;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

/** Explicit single-school deployment. No schema DDL and no seed credentials in the web process. */
@Component
@Profile("school")
public final class SchoolRuntime implements SmartInitializingSingleton {
    private final Environment env;
    private final OfficeStore store;
    private final MaterialCatalog materials;
    private final RiskPolicies risk;
    private final WxGateway wx;
    private final RepairOfficialGateway official;

    SchoolRuntime(Environment env,OfficeStore store,MaterialCatalog materials,RiskPolicies risk,
                  WxGateway wx,RepairOfficialGateway official) {
        this.env=env;
        this.store=store;
        this.materials=materials;
        this.risk=risk;
        this.wx=wx;
        this.official=official;
    }

    private static void require(boolean ok,String reason) {
        if(!ok) throw new IllegalStateException("School startup rejected. "+reason);
    }

    private static String required(Function<String,String> read,String key) {
        var value=read.apply(key);
        require(value!=null && !value.isBlank(),"Missing "+key);
        return value;
    }

    static String url(Function<String,String> read) {
        String code=required(read,"CAMPUS_SCHOOL_CODE");
        require(code.matches("[a-z][a-z0-9_]{2,31}") && !Set.of("pilot","office","campus_pilot").contains(code),
            "Choose a dedicated school code.");
        String port=required(read,"CAMPUS_SCHOOL_DB_PORT");
        require(port.matches("[1-9][0-9]{0,4}") && Integer.parseInt(port)<=65535,"Invalid database port.");
        String user=required(read,"CAMPUS_SCHOOL_DB_USER");
        require(user.matches("[a-zA-Z][a-zA-Z0-9_]{2,31}") && !user.equalsIgnoreCase("root"),"Use a dedicated database user.");
        required(read,"CAMPUS_SCHOOL_DB_PASSWORD");
        return "jdbc:mysql://127.0.0.1:"+port+"/campus_"+code+
            "?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&connectTimeout=5000&sslMode=REQUIRED";
    }

    // Invoked before Spring creates a datasource, SQL initializer, HTTP listener or background jobs.
    public static void check(Environment env) {
        if(!env.matchesProfiles("school")) {
            require(List.of("CODE","NAME","ADMIN","ADMIN_NAME","DB_PORT","DB_USER","DB_PASSWORD","INITIAL_PASSWORD","HALLS")
                .stream().noneMatch(k->env.containsProperty("CAMPUS_SCHOOL_"+k)),
                "Use the school profile for school configuration.");
            return;
        }
        require(Set.of(env.getActiveProfiles()).equals(Set.of("local","school")) &&
            "school".equals(env.getProperty("spring.profiles.active")),"Select school only.");
        require(url(env::getProperty).equals(env.getProperty("spring.datasource.url")) &&
            env.getProperty("CAMPUS_SCHOOL_DB_USER").equals(env.getProperty("spring.datasource.username")) &&
            env.getProperty("CAMPUS_SCHOOL_DB_PASSWORD").equals(env.getProperty("spring.datasource.password")) &&
            "never".equals(env.getProperty("spring.sql.init.mode")) &&
            "127.0.0.1".equals(env.getProperty("server.address")),"Check datasource, SQL mode and loopback binding.");
        require(!env.containsProperty("CAMPUS_SCHOOL_INITIAL_PASSWORD"),"Remove the initialization secret from the service.");
    }

    static void verifySchema(OfficeStore store,String code) {
        require(store.count("SELECT DATABASE() = ?", "campus_"+code)==1 &&
            store.count("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE' AND engine='InnoDB'")>=92 &&
            store.count("SELECT COUNT(*) FROM information_schema.views WHERE table_schema=DATABASE()")>=6,
            "Apply all schema scripts to the dedicated school database first.");
        // Query every area that has gained tables or views during the latest releases.
        for(String name:List.of("campus_flow_assignment","campus_material_preview","campus_material_release",
            "campus_food_routed","campus_agent_run","campus_purchase_current","campus_budget_journal","campus_school_modules"))
            store.db.queryForList("SELECT 1 FROM "+name+" LIMIT 0");
    }

    @Override public void afterSingletonsInstantiated() {
        String code=env.getProperty("CAMPUS_SCHOOL_CODE");
        verifySchema(store,code);
        require(store.count("SELECT COUNT(*) FROM campus_school")==1 &&
            store.count("SELECT COUNT(*) FROM campus_school WHERE id=1 AND code=?",code)==1,
            "Expected one initialized school matching this instance.");
        require(materials.current().policy().formal(),"A school requires a formal material policy.");
        risk.current();
        // Leave messaging entirely disabled unless the operator provides configuration.
        boolean hasWx=List.of("APP_ID","SECRET","TODO_TEMPLATE","PROGRESS_TEMPLATE").stream()
            .anyMatch(k->env.containsProperty("CAMPUS_WECHAT_"+k));
        boolean hasOfficial=List.of("APP_ID","SECRET","CALLBACK","TEMPLATE").stream()
            .anyMatch(k->env.containsProperty("CAMPUS_OFFICIAL_"+k));
        require(!hasWx || wx.enabled() && wx.config().templates().size()==2,"Incomplete WeChat subscription configuration.");
        require(!hasOfficial || hasWx && official.enabled(),"Incomplete repair official account configuration.");
    }

    // The optional JSON array is only read by the one-time initializer. No sample names or duty grants.
    static List<String> halls(String raw) {
        if(raw==null || raw.isBlank()) return List.of();
        Object data;
        try {
            data=new ObjectMapper().readerFor(Object.class)
                .with(tools.jackson.databind.DeserializationFeature.FAIL_ON_TRAILING_TOKENS).readValue(raw);
        } catch(RuntimeException invalid) {
            throw new IllegalStateException("Expected a JSON array in CAMPUS_SCHOOL_HALLS.");
        }
        require(data instanceof List<?>,"Expected a JSON array in CAMPUS_SCHOOL_HALLS.");
        var names=new ArrayList<String>();
        var keys=new HashSet<String>();
        for(var item:(List<?>)data) {
            require(item instanceof String,"Each school hall requires a name.");
            String input=(String)item;
            require(input.codePoints().noneMatch(c->Character.isISOControl(c) || Character.getType(c)==Character.FORMAT ||
                Character.getType(c)==Character.SURROGATE || c==0x2028 || c==0x2029),"Invalid characters in school hall name.");
            String name=input.strip();
            String key=java.text.Normalizer.normalize(name,java.text.Normalizer.Form.NFKC).strip().toLowerCase(Locale.ROOT);
            require(!key.isEmpty() && name.codePointCount(0,name.length())<=60,"School hall names must be 1 to 60 characters.");
            require(keys.add(key),"Duplicate school hall name.");
            names.add(name);
        }
        return List.copyOf(names);
    }

    /** Run once, with no Spring web context. No listeners, scheduled work or external providers. */
    public static void initialize() {
        String jdbc=url(System::getenv);
        String password=required(System::getenv,"CAMPUS_SCHOOL_INITIAL_PASSWORD");
        String school=required(System::getenv,"CAMPUS_SCHOOL_NAME");
        String admin=required(System::getenv,"CAMPUS_SCHOOL_ADMIN");
        String display=required(System::getenv,"CAMPUS_SCHOOL_ADMIN_NAME");
        var halls=halls(System.getenv("CAMPUS_SCHOOL_HALLS"));
        var fields=new Fields(Map.of("school",school,"admin",admin,"name",display));
        var source=new DriverManagerDataSource(jdbc,System.getenv("CAMPUS_SCHOOL_DB_USER"),System.getenv("CAMPUS_SCHOOL_DB_PASSWORD"));
        var store=new OfficeStore(new JdbcTemplate(source));
        String code=System.getenv("CAMPUS_SCHOOL_CODE");
        var mapper=new ObjectMapper();
        new TransactionTemplate(new DataSourceTransactionManager(source)).executeWithoutResult(tx->{
            verifySchema(store,code);
            require(store.count("SELECT COUNT(*) FROM campus_school")==0,"School already initialized.");
            String name=fields.text("school",80);
            store.db.update("INSERT INTO campus_school(id,code,name) VALUES(1,?,?)",code,name);
            store.db.update("INSERT INTO campus_org_unit(id,school_id,parent_id,code,name) VALUES(1,1,NULL,'SCHOOL',?)",name);
            for(int i=0;i<halls.size();i++)
                store.db.update("INSERT INTO campus_food_hall(school_id,id,name) VALUES(1,?,?)",i+1,halls.get(i));
            long user=store.createUser(fields.code("admin"),fields.text("name",60),1,List.of("super_admin"),true,password);
            // Version 1 belongs to the historic local pilot format. Start with a typed, unconfirmed version.
            var pending=MaterialPolicy.CATEGORIES.stream().map(category->new MaterialRules.Rule(category,1,
                MaterialPolicy.MAX_CENTS,List.of(new MaterialRules.Requirement("voucher","报账凭证",1,8)),false)).toList();
            var policy=mapper.writeValueAsString(Map.of("mode","campus_materials","formal",true,"manualReview",true,
                "name","校方材料清单待核定","rules",pending));
            store.db.update("""
                INSERT INTO campus_rule_version(school_id,version_no,receipt_limit_cents,policy_json,published_by)
                VALUES(1,2,100000,?,?)
                """,policy,user);
            long version=store.insertedId();
            store.db.update("""
                INSERT INTO campus_material_release(school_id,rule_version_id,basis,band_count,confirmed_count)
                VALUES(1,?,'初始化占位，待校方发布正式清单',?,0)
                """,version,MaterialPolicy.CATEGORIES.size());
            var catalog=new MaterialCatalog(store,mapper,new MaterialPolicy());
            require(catalog.current().policy().formal() && !catalog.ready(),"Material initialization failed.");
            new RiskPolicies(store,mapper).seed();
            store.audit(user,"school_initialized",1);
        });
        System.out.println("School initialized. Remove the initial password and complete material policy review.");
    }
}
