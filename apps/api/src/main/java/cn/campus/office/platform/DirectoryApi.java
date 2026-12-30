package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@RestController
@Profile("local")
@RequestMapping("/api/v1/admin")
class DirectoryApi {
    private final OfficeStore store;
    DirectoryApi(OfficeStore store) { this.store=store; }
    record Unit(long id,String code,String name,Long parentId) {}

    private Account editor(Ticket ticket) {
        var actor=store.writing(ticket.token(),true);
        if(!actor.has("super_admin")) throw forbidden();
        return actor;
    }
    private List<Unit> units() {
        return store.db.query("SELECT id,code,name,parent_id FROM campus_org_unit WHERE school_id=1 ORDER BY id",
            (rs,n)->new Unit(rs.getLong(1),rs.getString(2),rs.getString(3),rs.getObject(4,Long.class)));
    }
    private static Unit findUnit(List<Unit> units,long id) {
        return units.stream().filter(u->u.id==id).findFirst().orElseThrow(()->invalid("请选择有效部门"));
    }
    @GetMapping("/directory")
    public Object directory(@AuthenticationPrincipal Ticket ticket) {
        boolean superAdmin=ticket.user().has("super_admin");
        if(!superAdmin && !ticket.user().has("administrator")) throw forbidden();
        return Map.of("units",units(),"users",superAdmin?store.accounts(null):List.of());
    }
    @PostMapping("/units") @Transactional
    public Object createUnit(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> data) {
        var actor=editor(ticket);
        var fields=new Fields(data).only("code","name","parentId");
        var parent=findUnit(units(),fields.id("parentId"));
        var name=fields.text("name",80);
        var code=fields.code("code");
        store.db.update("INSERT INTO campus_org_unit(school_id,parent_id,code,name) VALUES(1,?,?,?)",parent.id,code,name);
        var id=store.insertedId();
        store.audit(actor.id(),"create_unit",id);
        return new Unit(id,code,name,parent.id);
    }
    @PutMapping("/units/{id}") @Transactional
    public Object editUnit(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> data) {
        var actor=editor(ticket);
        var fields=new Fields(data).only("name","parentId");
        var all=units();
        var unit=findUnit(all,id);
        if(unit.parentId==null) throw forbidden();
        var parent=fields.id("parentId");
        var seen=new HashSet<Long>();
        seen.add(id);
        for(Long next=parent;next!=null;next=findUnit(all,next).parentId)
            if(!seen.add(next)) throw invalid("上级部门不能是本部门或下级部门");
        var name=fields.text("name",80);
        store.db.update("UPDATE campus_org_unit SET name=?,parent_id=? WHERE school_id=1 AND id=?",name,parent,id);
        store.audit(actor.id(),"edit_unit",id);
        return new Unit(id,unit.code,name,parent);
    }
    static List<String> validateRoles(List<?> input) {
        var roles=new LinkedHashSet<String>();
        for(Object item:input) {
            if(!(item instanceof String role) || !OfficeStore.ROLES.contains(role) || !roles.add(role))
                throw invalid("请选择有效且不重复的角色");
        }
        if(roles.isEmpty()) throw invalid("请选择角色");
        if(roles.size()>1 && !Collections.disjoint(roles,Set.of("super_admin","administrator","repairer","vendor")))
            throw invalid("管理、维修和外协角色均需独立设置");
        return List.copyOf(roles);
    }
    @PostMapping("/users") @Transactional
    public Object createUser(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> data) {
        var actor=editor(ticket);
        var fields=new Fields(data).only("username","name","password","unitId","roles","enabled");
        var unit=findUnit(units(),fields.id("unitId"));
        var roles=validateRoles(fields.list("roles",OfficeStore.ROLES.size()));
        if(roles.contains("super_admin")) throw forbidden();
        long id=store.createUser(fields.code("username"),fields.text("name",60),unit.id,roles,
            fields.flag("enabled"),fields.password("password"));
        store.audit(actor.id(),"create_user",id);
        return store.user(id);
    }
    @PutMapping("/users/{id}") @Transactional
    public Object editUser(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> data) {
        var actor=editor(ticket);
        var target=store.user(id);
        if(id==actor.id() || target.has("super_admin")) throw forbidden();
        var fields=new Fields(data).only("name","password","unitId","roles","enabled");
        var unit=findUnit(units(),fields.id("unitId"));
        var roles=validateRoles(fields.list("roles",OfficeStore.ROLES.size()));
        if(roles.contains("super_admin")) throw forbidden();
        var enabled=fields.flag("enabled");
        var db=store.db;
        var proposed=new Account(id,target.username(),fields.text("name",60),unit.id,unit.name,roles,enabled);
        var blocked=db.query("""
            SELECT a.stage,c.unit_id FROM campus_assignment a JOIN campus_claim_revision c
              ON c.school_id=a.school_id AND c.id=a.revision_id
            WHERE a.school_id=1 AND a.user_id=? AND c.state='in_review' AND a.stage>=c.current_stage
              AND ((a.stage=2 AND a.slot=0) OR NOT EXISTS (SELECT 1 FROM campus_approval_record p WHERE p.school_id=a.school_id
                  AND p.revision_id=a.revision_id AND p.stage=a.stage AND p.slot=a.slot))
            """,(rs,n)->!Routing.qualified(proposed,rs.getInt(1),rs.getLong(2)),id);
        if(blocked.contains(true)) throw conflict("该人员有未完成的审批安排，请先处理在途单据");
        ApprovalRouting.checkChanges(store,proposed);
        MealDuties.checkDirectory(store,proposed);
        PurchaseBook.checkDirectory(store,proposed);
        TravelBook.checkDirectory(store,proposed);
        PaymentBook.checkDirectory(store,proposed);
        if(AnnouncementRules.canManage(target) && !AnnouncementRules.canManage(proposed) && store.count("""
            SELECT COUNT(*) FROM campus_meeting_task t JOIN campus_meeting m
              ON m.school_id=t.school_id AND m.id=t.meeting_id
            WHERE t.school_id=1 AND m.publisher_id=? AND t.state<>'accepted'
            """,id)>0)
            throw conflict("该管理员仍有会议任务待督办，请先办结再调整身份");
        if(store.count("""
            SELECT COUNT(*) FROM campus_leave l LEFT JOIN campus_leave_step s ON s.school_id=l.school_id
                AND s.leave_id=l.id AND s.revision_no=l.revision_no
            WHERE l.school_id=1 AND l.state IN ('pending','approved','closing')
              AND ((l.owner_id=? AND ?=0) OR (COALESCE(s.user_id,l.approver_id)=? AND (
                 (COALESCE(s.stage,1)=1 AND (l.unit_id<>? OR ?=0)) OR
                 (l.state='pending' AND s.signed_by IS NULL AND ((s.stage=3 AND ?=0) OR (s.stage=4 AND ?=0))))))
            """,id,enabled && proposed.has("teacher"),id,unit.id(),enabled && proposed.has("department_head"),
                enabled && proposed.has("supervising_leader"),enabled && proposed.has("school_leader"))>0)
            throw conflict("该人员有在途请假或销假，请先办结再调整身份");
        if(target.repairWorker() && (!enabled || !roles.equals(target.roles()))) {
            int revoked=db.update("""
                UPDATE campus_repair_provider SET enabled=0,binding_version=binding_version+1
                WHERE school_id=1 AND user_id=? AND enabled=1
                """,id);
            if(revoked>0) store.audit(actor.id(),"repair_provider_revoked",id);
        }
        db.update("UPDATE campus_user SET display_name=?,home_unit_id=?,enabled=? WHERE school_id=1 AND id=?",
            proposed.name(),unit.id,enabled,id);
        db.update("DELETE FROM campus_role_grant WHERE school_id=1 AND user_id=?",id);
        store.grant(id,unit.id,roles);
        if(data.containsKey("password")) {
            db.update("UPDATE campus_credential SET password_hash=?,failed_attempts=0,locked_until=NULL WHERE school_id=1 AND user_id=?",
                store.hashPassword(fields.password("password")),id);
            store.audit(actor.id(),"reset_password",id);
        }
        if(!enabled || data.containsKey("password")) WxInbox.revoke(store,actor.id(),id);
        if(target.has("vendor") && (!enabled || !roles.equals(target.roles()) || data.containsKey("password")))
            RepairOfficial.revoke(store,id);
        db.update("DELETE FROM campus_session WHERE school_id=1 AND user_id=?",id);
        store.audit(actor.id(),enabled?"edit_user":"disable_user",id);
        return store.user(id);
    }
}
