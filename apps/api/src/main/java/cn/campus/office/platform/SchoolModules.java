package cn.campus.office.platform;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

@RestController
@Profile("local")
@RequestMapping("/api/v1")
class SchoolModules {
    private final OfficeStore store;
    SchoolModules(OfficeStore store) { this.store=store; }

    record Settings(long version,boolean food,boolean meals,boolean purchases,boolean budgets) {
        static Settings parse(Map<String,Object> body) {
            var f=new Fields(body).only("version","food","meals","purchases","budgets");
            var s=new Settings(f.id("version"),f.flag("food"),f.flag("meals"),f.flag("purchases"),f.flag("budgets"));
            if(s.meals && !s.food) throw invalid("开通陪餐管理需同时开通校园食安");
            if(s.purchases && !s.budgets) throw invalid("开通事前采购需同时开通预算管理");
            return s;
        }
        void require(String key) {
            if(!switch(key) {
                case "food" -> food;
                case "meals" -> meals;
                case "purchases" -> purchases;
                case "budgets" -> budgets;
                default -> false;
            }) throw new OfficeError(403,"学校尚未开通此业务，请刷新工作台或联系学校管理员");
        }
    }
    // Called after OfficeStore.writing obtains the same school lock as the configuration writer.
    static Settings current(OfficeStore store) {
        return store.db.queryForObject("""
          SELECT COALESCE(m.version_no,1),COALESCE(m.food,s.code='CAMPUS_PILOT'),
                 COALESCE(m.meals,s.code='CAMPUS_PILOT'),COALESCE(m.purchases,s.code='CAMPUS_PILOT'),
                 COALESCE(m.budgets,s.code='CAMPUS_PILOT')
          FROM campus_school s LEFT JOIN campus_school_modules m ON s.id=m.school_id
          WHERE s.id=1 ORDER BY m.version_no DESC LIMIT 1
          """,(r,i)->new Settings(r.getLong(1),r.getBoolean(2),r.getBoolean(3),r.getBoolean(4),r.getBoolean(5)));
    }

    @GetMapping("/auth/modules")
    public Settings read(@AuthenticationPrincipal Ticket ticket) { return current(store); }

    @PostMapping("/admin/modules")
    @Transactional(isolation=Isolation.READ_COMMITTED)
    public Settings update(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var actor=store.writing(ticket.token(),true);
        if(!actor.has("super_admin")) throw forbidden();
        var change=Settings.parse(body);
        var before=current(store);
        if(before.version!=change.version) throw conflict("配置已在其他窗口更新，请先重新加载");
        if(change.equals(before)) return before;
        if(!change.budgets && before.budgets && store.count("SELECT COUNT(*) FROM campus_travel WHERE school_id=1 AND state NOT IN ('closed','cancelled','rejected')")>0)
            throw conflict("请先办结在途差旅与借款");
        if(!change.budgets && before.budgets && store.count("""
            SELECT COUNT(*) FROM campus_pay_item WHERE school_id=1 AND state IN ('pending','ready','paid','reversing')
            """)>0) throw conflict("请先办结待审批、付款、入账或冲正中的付款单");
        if(change.food && !before.food && store.count("SELECT COUNT(*) FROM campus_food_hall WHERE school_id=1")==0)
            throw conflict("请先在学校食堂名册中登记至少一间食堂，再开通校园食安");
        store.db.update("""
            INSERT INTO campus_school_modules(school_id,version_no,food,meals,purchases,budgets,actor_id)
            VALUES(1,?,?,?,?,?,?)
            """,change.version+1,change.food,change.meals,change.purchases,change.budgets,actor.id());
        store.audit(actor.id(),"school_modules",change.version+1);
        return current(store);
    }
}
