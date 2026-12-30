package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class ApprovalRouting {
    private final OfficeStore store;

    ApprovalRouting(OfficeStore store) { this.store=store; }

    record Route(long unitId,int version,List<Long> approvers) {}
    List<Route> routes() { return routes(null); }
    private List<Route> routes(Long unit) {
        return store.db.query("""
            SELECT u.id,COALESCE(r.version_no,0),r.head_id,r.finance_id,r.leader_id,r.principal_id
            FROM campus_org_unit u LEFT JOIN campus_flow_route r ON r.school_id=u.school_id AND r.unit_id=u.id
            WHERE u.school_id=1
            """+(unit==null?"ORDER BY u.id":"AND u.id=?"),(rs,n)->new Route(rs.getLong(1),rs.getInt(2),Arrays.asList(rs.getObject(3,Long.class),
                rs.getObject(4,Long.class),rs.getObject(5,Long.class),rs.getObject(6,Long.class))),unit==null?new Object[0]:new Object[]{unit});
    }
    Route route(long unit) {
        return routes(unit).stream().findFirst().orElseThrow(()->invalid("请选择有效部门"));
    }
    List<Account> purchase(Account owner) {
        return Routing.assign(owner,store.approvers(),route(owner.unitId()).approvers(),List.of(1,2),Set.of());
    }
    Account head(Account owner) { return head(owner.id(),owner.unitId()); }
    Account head(long ownerId,long unitId) {
        Long id=route(unitId).approvers().getFirst();
        return (id==null?store.approvers():store.accounts(id)).stream().filter(a->a.id()!=ownerId && Routing.qualified(a,1,unitId))
            .findFirst().orElseThrow(()->conflict("请先配置本部门其他在岗负责人，申请人不能自审"));
    }
    Account candidate(long id,int stage,long unitId) {
        return store.accounts(id).stream().filter(a->Routing.qualified(a,stage,unitId))
            .findFirst().orElseThrow(()->invalid("第 "+stage+" 级人员未启用、角色或部门不匹配"));
    }

    static void checkChanges(OfficeStore store,Account proposed) {
        long id=proposed.id();
        var invalidated=store.db.query("""
            SELECT unit_id, CASE WHEN head_id=? THEN 1 WHEN finance_id=? THEN 2 WHEN leader_id=? THEN 3 ELSE 4 END
            FROM campus_flow_route WHERE school_id=1 AND ? IN (head_id,finance_id,leader_id,principal_id)
            UNION ALL
            SELECT unit_id,stage FROM campus_flow_delegate WHERE school_id=1 AND ? IN (user_id,agent_id)
              AND revoked_at IS NULL AND ends_at>UTC_TIMESTAMP(3)
            UNION ALL
            SELECT r.unit_id,j.stage FROM campus_flow_rule r
              JOIN JSON_TABLE(r.co_json,'$[*]' COLUMNS(stage INT PATH '$.stage', signer BIGINT PATH '$.userId')) j
            WHERE r.school_id=1 AND r.enabled AND j.signer=?
            UNION ALL
            SELECT r.unit_id,1 FROM campus_flow_repair a JOIN campus_repair r
              ON r.school_id=a.school_id AND r.id=a.repair_id
            WHERE a.school_id=1 AND a.user_id=? AND (r.state='pricing' OR (r.state='paused' AND r.prior_state='pricing'))
            """,(r,n)->!Routing.qualified(proposed,r.getInt(2),r.getLong(1)),id,id,id,id,id,id,id);
        if(invalidated.contains(true)) throw conflict("该人员仍有审批配置、会签、临时代理或待审报价，请先调整配置或交接");
    }

    static long record(OfficeStore store,Account actor,String action,String detail,String reason,String module,long objectId) {
        store.db.update("""
            INSERT INTO campus_flow_history(school_id,actor_id,actor_name,action_label,detail,reason,module,object_id)
            VALUES(1,?,?,?,?,?,?,?)
            """,actor==null?null:actor.id(),actor==null?"系统":actor.name(),action,detail,reason,module,objectId);
        return store.insertedId();
    }

    // Under the revision lock, freeze the actual signer for history, archive checks and future visibility.
    static int confirmActor(OfficeStore store,Account actor,ClaimAccess.Claim claim) {
        record Assigned(long principal,String name,Long delegation,int slot) {}
        var assigned=store.db.query("""
            SELECT principal_id,actor_name,delegate_id,slot FROM campus_flow_assignment
            WHERE school_id=1 AND revision_id=? AND stage=? AND user_id=? AND NOT signed
            """,(r,n)->new Assigned(r.getLong(1),r.getString(2),r.getObject(3,Long.class),r.getInt(4)),
            claim.id(),claim.stage(),actor.id()).stream().findFirst().orElseThrow(OfficeError::forbidden);
        if(assigned.delegation()==null) return assigned.slot;
        if(store.db.update("""
            UPDATE campus_assignment SET user_id=?,actor_name=?
            WHERE school_id=1 AND revision_id=? AND stage=? AND user_id=? AND slot=?
            """,actor.id(),actor.name(),claim.id(),claim.stage(),assigned.principal(),assigned.slot)!=1)
            throw conflict("审批安排已变化，请刷新");
        record(store,actor,"代理审批",claim.claimNo()+" 第 "+claim.revision()+" 版 · 第 "+claim.stage()+" 级 · "
            +assigned.name()+" → "+actor.name(),"临时代理 #"+assigned.delegation(),"claim",claim.id());
        store.audit(actor.id(),"claim_proxy_decision",claim.id());
        return assigned.slot;
    }
}
