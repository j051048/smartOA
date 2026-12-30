package cn.campus.office.platform;

import java.nio.file.*;
import java.io.IOException;
import org.springframework.boot.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/** Dedicated local school only. Existing users and passwords are never overwritten. */
@Component
@Profile("local & !school")
class PilotData implements ApplicationRunner {
    // The document-engine pilot needs the normal working directory for local OCR models.
    // Keep its generated credentials strictly separate from the ordinary pilot.
    private static String reviewFixture() {
        if("unavailable".equals(FinanceWorker.VERSION)) throw new IllegalStateException("Missing local review fixture assets");
        return "ocr-"+FinanceWorker.VERSION.substring(0,16);
    }
    private static final Path ACCOUNTS=Boolean.getBoolean("campus.isolated-review")
        ? Path.of(".local","verification","review",reviewFixture(),
            "pilot",".local","campus-accounts.txt")
        : Boolean.getBoolean("campus.isolated-formal")
        ? Path.of(".local","verification","formal","pilot",".local","campus-accounts.txt")
        : Boolean.getBoolean("campus.isolated-previews")
        ? Path.of(".local","verification","previews","pilot",".local","campus-accounts.txt")
        : Path.of(".local","campus-accounts.txt");
    private final OfficeStore store;
    private final MaterialCatalog catalog;
    private final RiskPolicies risk;
    PilotData(OfficeStore store,MaterialCatalog catalog,RiskPolicies risk) {
        this.store=store; this.catalog=catalog; this.risk=risk;
    }

    @Override @Transactional(rollbackFor=Exception.class)
    public void run(ApplicationArguments args) throws IOException {
        if(store.count("SELECT count(*) FROM campus_school")>0) {
            if(store.count("SELECT count(*) FROM campus_school WHERE id=1 AND code='CAMPUS_PILOT'")!=1)
                throw new IllegalStateException("Expected a dedicated local pilot database.");
            risk.seed();
            var additional=new StringBuilder();
            seedRepairStaff(additional);
            seedFood();
            if(!additional.isEmpty()) {
                Files.createDirectories(ACCOUNTS.getParent());
                if(Files.exists(ACCOUNTS) && Files.size(ACCOUNTS)>0 && !Files.readString(ACCOUNTS).endsWith("\n"))
                    additional.insert(0,'\n');
                Files.writeString(ACCOUNTS,additional,StandardOpenOption.CREATE,StandardOpenOption.APPEND);
            }
            return;
        }
        var db=store.db;
        db.update("INSERT INTO campus_school(id,code,name) VALUES(1,'CAMPUS_PILOT','示范学校')");
        db.update("""
            INSERT INTO campus_org_unit(id,school_id,parent_id,code,name) VALUES
            (1,1,NULL,'SCHOOL','示范学校'),(2,1,1,'TEACHING','教学部'),(3,1,1,'FINANCE','财务处'),
            (4,1,1,'OFFICE','校务办公室'),(5,1,1,'AFFAIRS','总务处')
            """);
        record Seed(String username,String name,int unit,String role) {}
        var initial=new Seed[]{
            new Seed("teacher","陈晓宁",2,"teacher"),
            new Seed("head","李明远",2,"department_head"),
            new Seed("finance","张文静",3,"finance"),
            new Seed("leader","周思涵",2,"supervising_leader"),
            new Seed("principal","王建华",4,"school_leader"),
            new Seed("admin","何文斌",4,"administrator"),
            new Seed("root","校务配置员",4,"super_admin"),
            new Seed("other","许海燕",5,"teacher"),
            new Seed("otherhead","赵海峰",5,"department_head"),
            new Seed("otherleader","郑志宏",5,"supervising_leader")
        };
        var access=new StringBuilder();
        long root=0;
        for(Seed seed:initial) {
            var password=store.randomString(12);
            long id=store.createUser(seed.username,seed.name,seed.unit,java.util.List.of(seed.role),true,password);
            if(seed.role.equals("super_admin")) root=id;
            access.append(seed.username).append('\t').append(password).append('\t').append(seed.name).append('\n');
        }
        db.update("""
            INSERT INTO campus_rule_version(school_id,version_no,receipt_limit_cents,policy_json,published_by)
            VALUES(1,1,100000,JSON_OBJECT('mode','local_pilot','minFiles',1,'maxFiles',8,'manualReview',true),?)
            """,root);
        // Do not change the original generic policy or existing pilot databases.
        var rules=MaterialRules.pilot().rules().stream().map(r->java.util.Map.of(
            "category",r.category(),"fromCents",r.fromCents(),"toCents",r.toCents(),
            "requirements",java.util.List.of(
                java.util.Map.of("code","voucher","label","报账凭证","min",1,"max",8),
                java.util.Map.of("code","contract","label","合同","min",0,"max",2)))).toList();
        catalog.publish(root,new Fields(java.util.Map.of("baseVersion",1,"name","本地试点 · 凭证与合同","rules",rules)));
        risk.seed();
        store.audit(root,"pilot_initialized",1);
        seedRepairStaff(access);
        seedFood();
        Files.createDirectories(ACCOUNTS.getParent());
        Files.writeString(ACCOUNTS,access,StandardOpenOption.CREATE_NEW);
    }

    // One-time assignments for the dedicated local school. Changes to duties persist across restarts.
    private void seedFood() {
        if(store.count("SELECT COUNT(*) FROM campus_food_hall WHERE school_id=1")>0) return;
        store.db.update("INSERT INTO campus_food_hall(school_id,id,name) VALUES(1,1,'第一食堂'),(1,2,'第二食堂')");
        store.db.update("""
            INSERT INTO campus_food_duty(school_id,hall_id,user_id,duty)
            SELECT h.school_id,h.id,u.id,CASE
              WHEN u.staff_code='admin' THEN 'inspect'
              WHEN u.staff_code='principal' THEN 'lead'
              WHEN u.staff_code IN ('leader','otherleader') THEN 'review'
              ELSE 'fix' END
            FROM campus_food_hall h JOIN campus_user u ON u.school_id=h.school_id
            WHERE h.school_id=1 AND (u.staff_code IN ('admin','principal','leader','otherleader')
              OR (h.id=1 AND u.staff_code='head') OR (h.id=2 AND u.staff_code='otherhead'))
            """);
    }

    private void seedRepairStaff(StringBuilder access) {
        var db=store.db;
        db.queryForObject("SELECT id FROM campus_school WHERE id=1 FOR UPDATE",Long.class);
        var unit=db.queryForObject("SELECT id FROM campus_org_unit WHERE school_id=1 AND code='AFFAIRS'",Long.class);
        for(String role:java.util.List.of("repairer","vendor")) {
            if(store.count("SELECT count(*) FROM campus_user WHERE school_id=1 AND staff_code=?",role)>0) continue;
            boolean external=role.equals("vendor");
            var name=external?"王师傅":"赵师傅";
            var password=store.randomString(12);
            long id=store.createUser(role,name,unit,java.util.List.of(role),true,password);
            var input=new RepairProviders.ProfileInput(external?"示范维保公司":"",name,external?"000-00002":"00001",
                external?RepairProviders.today().plusYears(1):null,true);
            RepairProviders.persist(store,id,external?"external":"internal",input,false);
            store.audit(id,"pilot_repair_initialized",id);
            access.append(role).append('\t').append(password).append('\t').append(name).append('\n');
        }
    }
}
