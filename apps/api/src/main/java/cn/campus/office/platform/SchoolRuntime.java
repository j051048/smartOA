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

    private static boolean container(Function<String,String> read) {
        String flag=Objects.requireNonNullElse(read.apply("CAMPUS_CONTAINER"),"false");
        require(flag.equals("true") || flag.equals("false"),"Invalid container setting.");
        return flag.equals("true");
    }

    private static String host(Function<String,String> read,String key) {
        String value=Objects.requireNonNullElse(read.apply(key),"127.0.0.1");
        require(value.length()<=253 && Arrays.stream(value.split("\\.",-1))
            .allMatch(part->part.matches("[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")),
            "Use only a DB host, without protocol, port or URL options.");
        require(container(read) || value.equals("127.0.0.1"),"External DB requires container mode.");
        return value;
    }

    private static int port(String value) {
        require(value.matches("[1-9][0-9]{0,4}") && Integer.parseInt(value)<=65535,"Invalid database port.");
        return Integer.parseInt(value);
    }

    private static final String JDBC_OPTIONS="?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&connectTimeout=5000&sslMode=";

    static String url(Function<String,String> read) {
        String code=required(read,"CAMPUS_SCHOOL_CODE");
        require(code.matches("[a-z][a-z0-9_]{2,31}") && !Set.of("pilot","office","campus_pilot").contains(code),
            "Choose a dedicated school code.");
        int port=port(required(read,"CAMPUS_SCHOOL_DB_PORT"));
        String host=host(read,"CAMPUS_SCHOOL_DB_HOST");
        String tls=Objects.requireNonNullElse(read.apply("CAMPUS_SCHOOL_DB_TLS"),"REQUIRED");
        require(Set.of("REQUIRED","VERIFY_IDENTITY").contains(tls),"School MySQL requires TLS.");
        require(host.equals("127.0.0.1") || tls.equals("VERIFY_IDENTITY") || "1".equals(read.apply("CAMPUS_ALLOW_TEST_DB_TLS")),
            "Remote school databases require TLS identity verification.");
        if(read.apply("CAMPUS_SCHOOL_DB_CA")!=null) require(tls.equals("VERIFY_IDENTITY"),"Verify school DB identity when using a CA.");
        String user=required(read,"CAMPUS_SCHOOL_DB_USER");
        require(user.matches("[a-zA-Z][a-zA-Z0-9_]{2,31}") && !user.equalsIgnoreCase("root"),"Use a dedicated database user.");
        required(read,"CAMPUS_SCHOOL_DB_PASSWORD");
        return "jdbc:mysql://"+host+":"+port+"/campus_"+code+JDBC_OPTIONS+tls;
    }

    // Invoked before Spring creates a datasource, SQL initializer, HTTP listener or background jobs.
    public static void check(Environment env) {
        boolean school=env.matchesProfiles("school"), demo=env.matchesProfiles("demo");
        boolean docker=container(env::getProperty);
        String expected=school?"school":demo?"demo":"development";
        require(expected.equals(env.getProperty("CAMPUS_ENV",expected)) && !(demo && school),
            "Deployment environment and active profiles disagree.");
        String address=env.getProperty("server.address","127.0.0.1");
        require(address.equals("127.0.0.1") || docker && (demo || school) && address.equals("0.0.0.0"),
            "Only explicitly isolated containers may listen outside loopback.");
        require(List.of("MIGRATION_PASSWORD","DB_ADMIN_PASSWORD","BACKUP_PASSWORD","BACKUP_KEY","RESTORE_ADMIN_PASSWORD")
            .stream().noneMatch(k->env.containsProperty("CAMPUS_SCHOOL_"+k)),
            "Operator credentials must not be passed to the API.");
        if(!school) {
            require(!env.containsProperty("CAMPUS_SERVICE_KEY") && !env.containsProperty("CAMPUS_SERVICE_URL"),
                "Only the school API may receive customer service settings.");
            require(!env.containsProperty("CAMPUS_COMPANY_AI_KEY") && !env.containsProperty("CAMPUS_COMPANY_AI_URL"),
                "Only the school API may receive company gateway settings.");
            require(List.of("CODE","NAME","ADMIN","ADMIN_NAME","DB_PORT","DB_HOST","DB_TLS","DB_CA","DB_USER","DB_PASSWORD","INITIAL_PASSWORD","HALLS")
                .stream().noneMatch(k->env.containsProperty("CAMPUS_SCHOOL_"+k)),
                "Use the school profile for school configuration.");
            if(demo) {
                require(Set.of(env.getActiveProfiles()).equals(Set.of("local","demo")) && "demo".equals(env.getProperty("spring.profiles.active")),
                    "Select demo only.");
                String server=host(env::getProperty,"CAMPUS_DEMO_DB_HOST");
                int dbPort=port(required(env::getProperty,"CAMPUS_DEMO_DB_PORT"));
                String jdbc="jdbc:mysql://"+server+":"+dbPort+"/campus_office"+JDBC_OPTIONS+"REQUIRED";
                require(jdbc.equals(env.getProperty("spring.datasource.url")) && "campus_app".equals(env.getProperty("spring.datasource.username"))
                    && "always".equals(env.getProperty("spring.sql.init.mode")),"Dedicated demo database required.");
                require(required(env::getProperty,"CAMPUS_MYSQL_PASSWORD").equals(env.getProperty("spring.datasource.password")),
                    "Use only the demo application credential.");
                require(!env.containsProperty("CAMPUS_WECHAT_SECRET") && !env.containsProperty("CAMPUS_OFFICIAL_SECRET"),
                    "Demo must not receive real messaging credentials.");
            } else {
                require(!docker && !env.containsProperty("CAMPUS_DEMO_DB_HOST") && !env.containsProperty("CAMPUS_DEMO_DB_PORT"),
                    "Select a container profile explicitly.");
                String jdbc=env.getProperty("spring.datasource.url");
                if(jdbc!=null) require(jdbc.matches("jdbc:mysql://127[.]0[.]0[.]1:[0-9]{1,5}/campus_office[?].+"),
                    "Development requires a local pilot database.");
            }
            return;
        }
        require(Set.of(env.getActiveProfiles()).equals(Set.of("local","school")) &&
            "school".equals(env.getProperty("spring.profiles.active")),"Select school only.");
        require(url(env::getProperty).equals(env.getProperty("spring.datasource.url")) &&
            env.getProperty("CAMPUS_SCHOOL_DB_USER").equals(env.getProperty("spring.datasource.username")) &&
            env.getProperty("CAMPUS_SCHOOL_DB_PASSWORD").equals(env.getProperty("spring.datasource.password")) &&
            "never".equals(env.getProperty("spring.sql.init.mode")) &&
            !env.containsProperty("CAMPUS_MYSQL_PASSWORD") && !env.containsProperty("CAMPUS_DEMO_DB_HOST") &&
            !env.containsProperty("CAMPUS_DEMO_DB_PORT"),"Check datasource and school SQL mode.");
        require(!env.containsProperty("CAMPUS_SCHOOL_INITIAL_PASSWORD"),"Remove the initialization secret from the service.");
    }

    static void verifySchema(OfficeStore store,String code) {
        require(store.count("SELECT DATABASE() = ?", "campus_"+code)==1 &&
            store.count("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE' AND engine='InnoDB'")>=112 &&
            store.count("SELECT COUNT(*) FROM information_schema.views WHERE table_schema=DATABASE()")>=7,
            "Apply all school schema migrations before starting. "+SchoolSchema.pendingSummary(store)+SchoolSchema.GUIDANCE);
        // Query every area that has gained tables or views during the latest releases.
        for(String name:List.of("campus_archive_evidence","campus_archive_part","campus_flow_rule","campus_flow_snapshot","campus_flow_requirement","campus_material_preview","campus_material_release",
            "campus_food_routed","campus_agent_run","campus_purchase_current","campus_budget_journal","campus_school_modules",
            "campus_finance_handover","campus_finance_responsibility","campus_maintenance_run",
            "campus_payment_policy","campus_pay_dispatch","campus_pay_batch","campus_pay_item","campus_pay_event","campus_pay_reference","campus_pay_receipt","campus_pay_voucher"))
            store.db.queryForList("SELECT 1 FROM "+name+" LIMIT 0");
        store.db.queryForList("SELECT amount_cents FROM campus_pay_reference LIMIT 0");
        store.db.queryForList("SELECT evidence_version FROM campus_archive LIMIT 0");
        store.db.queryForList("SELECT required_version FROM campus_flow_snapshot LIMIT 0");
        store.db.queryForList("SELECT version_no,stages_json FROM campus_flow_requirement LIMIT 0");
        store.db.queryForList("SELECT slot,kind,reason,signed FROM campus_flow_assignment LIMIT 0");
    }

    public static String databaseTlsHint(Throwable error) {
        var pending=new ArrayDeque<Throwable>();
        if(error!=null) pending.add(error);
        var seen=Collections.newSetFromMap(new IdentityHashMap<Throwable,Boolean>());
        while(!pending.isEmpty()) {
            var current=pending.removeFirst();
            if(!seen.add(current)) continue;
            String text=(current.getClass().getName()+" "+Objects.toString(current.getMessage(),"")).toLowerCase(Locale.ROOT);
            if(text.contains("sslhandshake") || text.contains("pkix") || text.contains("ssl connection") || text.contains("ssl exception")
                || (text.contains("certificat") && (text.contains("path") || text.contains("chain") || text.contains("expired")
                    || text.contains("hostname") || text.contains("subject") || text.contains("unknown"))))
                return "School database TLS verification failed. Check CAMPUS_SCHOOL_DB_CA (the CA file must be readable by the API container) and CAMPUS_SCHOOL_DB_HOST (it must match a SAN in the MySQL server certificate). See deploy/coolify.md (Database TLS). Do not disable TLS for a real school.";
            if(current.getCause()!=null) pending.addLast(current.getCause());
            if(current instanceof java.sql.SQLException sql && sql.getNextException()!=null) pending.addLast(sql.getNextException());
        }
        return null;
    }

    @Override public void afterSingletonsInstantiated() {
        String code=env.getProperty("CAMPUS_SCHOOL_CODE");
        verifySchema(store,code);
        SchoolSchema.verifyHistory(store,container(env::getProperty));
        require(store.count("SELECT COUNT(*) FROM campus_school")==1 &&
            store.count("SELECT COUNT(*) FROM campus_school WHERE id=1 AND code=?",code)==1,
            "Expected one initialized school matching this instance.");
        require(materials.current().policy().formal(),"A school requires a formal material policy.");
        verifyAdminFactor(store);
        risk.current();
        // Leave messaging entirely disabled unless the operator provides configuration.
        boolean hasWx=List.of("APP_ID","SECRET","TODO_TEMPLATE","PROGRESS_TEMPLATE").stream()
            .anyMatch(k->env.containsProperty("CAMPUS_WECHAT_"+k));
        boolean hasOfficial=List.of("APP_ID","SECRET","CALLBACK","TEMPLATE").stream()
            .anyMatch(k->env.containsProperty("CAMPUS_OFFICIAL_"+k));
        require(!hasWx || wx.enabled() && wx.config().templates().size()==2,"Incomplete WeChat subscription configuration.");
        require(!hasOfficial || hasWx && official.enabled(),"Incomplete repair official account configuration.");
    }

    // Once a successful TOTP login exists, deployments and restores must provide a key.
    static void verifyAdminFactor(OfficeStore store) {
        if(store.factor.enabled()) {
            require(store.count("""
                SELECT COUNT(DISTINCT user_id) FROM campus_role_grant WHERE school_id=1 AND role_code='super_admin'
                """)==1,"Administrator TOTP requires exactly one school super administrator.");
        } else {
            require(store.count("""
                SELECT EXISTS(SELECT 1 FROM campus_audit WHERE school_id=1 AND event_code='admin_otp_used')
                """)==0,"School administrator TOTP previously active. Supply the current or rotated administrator TOTP secret.");
        }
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
        require(System.getenv("CAMPUS_SERVICE_KEY")==null && System.getenv("CAMPUS_SERVICE_URL")==null,
            "Remove customer service settings from initialization.");
        require("school".equals(System.getenv().getOrDefault("CAMPUS_ENV","school")),"Initialization requires a school.");
        require(System.getenv("CAMPUS_COMPANY_AI_KEY")==null && System.getenv("CAMPUS_COMPANY_AI_URL")==null,
            "Remove company gateway settings from initialization.");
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
            SchoolSchema.verifyHistory(store,container(System::getenv));
            require(store.count("SELECT COUNT(*) FROM campus_school")==0,"School already initialized.");
            String name=fields.text("school",80);
            store.db.update("INSERT INTO campus_school(id,code,name) VALUES(1,?,?)",code,name);
            store.db.update("INSERT INTO campus_org_unit(id,school_id,parent_id,code,name) VALUES(1,1,NULL,'SCHOOL',?)",name);
            for(int i=0;i<halls.size();i++)
                store.db.update("INSERT INTO campus_food_hall(school_id,id,name) VALUES(1,?,?)",i+1,halls.get(i));
            long user=store.createUser(fields.code("admin"),fields.text("name",60),1,List.of("super_admin"),true,password);
            store.db.update("INSERT INTO campus_flow_requirement(school_id,version_no,stages_json) VALUES(1,1,?)",
                mapper.writeValueAsString(FlowRules.FOUR_STAGES));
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
