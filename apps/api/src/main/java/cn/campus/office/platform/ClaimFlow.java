package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.ClaimAccess.Claim;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.reimbursement.ApprovalRound;
import static cn.campus.office.platform.OfficeError.*;

/** Parallel all-of slots inside sequential roles. All writes hold the revision's row lock. */
@Service @Profile("local")
class ClaimFlow {
    private final OfficeStore store;
    private final NoticeService notices;
    private final ObjectMapper mapper;
    ClaimFlow(OfficeStore store,NoticeService notices,ObjectMapper mapper) {
        this.store=store; this.notices=notices; this.mapper=mapper;
    }

    record Candidate(long id,String name,String unitName) {}
    List<Candidate> candidates(Claim claim) {
        if(!claim.canDecide()) throw forbidden();
        long unit=store.count("SELECT unit_id FROM campus_claim_revision WHERE school_id=1 AND id=?",claim.id());
        var excluded=new HashSet<>(store.db.queryForList("""
            SELECT principal_id FROM campus_flow_assignment WHERE school_id=1 AND revision_id=?
            UNION SELECT user_id FROM campus_flow_assignment WHERE school_id=1 AND revision_id=?
            UNION SELECT to_id FROM campus_finance_handover WHERE school_id=1 AND revision_id=?
            """,Long.class,claim.id(),claim.id(),claim.id()));
        excluded.add(claim.submitterId());
        if(claim.flow().steps().stream().filter(s->s.kind().equals("added")).count()>=8) return List.of();
        return store.accounts(null).stream().filter(a->!excluded.contains(a.id()) && Routing.qualified(a,claim.stage(),unit))
            .map(a->new Candidate(a.id(),a.name(),a.unitName())).toList();
    }
    static void checkVersion(Claim c,Fields f) {
        if(Budgets.number(f,"version",0,Integer.MAX_VALUE)!=c.flow().version()) throw conflict("审批安排已变化，请刷新后重试");
    }
    void add(Account actor,Claim claim,Fields f) {
        if(!claim.canDecide()) throw forbidden();
        if(store.school) frozen(claim.id()).checkStandard();
        checkVersion(claim,f);
        if(f.id("stage")!=claim.stage()) throw conflict("审批环节已变化，请刷新");
        long id=claim.id(),target=f.id("userId");
        String reason=f.text("reason",200);
        var person=candidates(claim).stream().filter(a->a.id()==target).findFirst()
            .orElseThrow(()->conflict("请选择本环节未参与审批的其他在岗人员，每单最多加签 8 人"));
        int stage=claim.stage();
        long slot=store.count("SELECT MAX(slot)+1 FROM campus_assignment WHERE school_id=1 AND revision_id=? AND stage=?",id,stage);
        store.db.update("""
            INSERT INTO campus_assignment(school_id,revision_id,stage,slot,user_id,actor_name,kind,reason)
            VALUES(1,?,?,?,?,?,'added',?)
            """,id,stage,slot,target,person.name(),reason);
        // Recheck after the insertion in case the caller's delegation expired or was displaced.
        if(store.count("""
            SELECT COUNT(*) FROM campus_flow_assignment WHERE school_id=1 AND revision_id=? AND stage=? AND user_id=? AND NOT signed
            """,id,stage,actor.id())!=1) throw conflict("当前代理安排已变化，请刷新");
        store.db.update("UPDATE campus_claim_revision SET lock_version=lock_version+1 WHERE school_id=1 AND id=?",id);
        long event=ApprovalRouting.record(store,actor,"报账加签",claim.claimNo()+" 第 "+claim.revision()+" 版 · "
            +ApprovalRound.steps().get(stage-1)+" · "+person.name()+" (#"+target+")",reason,"claim",id);
        store.audit(actor.id(),"claim_add_signer",id);
        long effective=store.count("""
            SELECT user_id FROM campus_flow_assignment WHERE school_id=1 AND revision_id=? AND stage=? AND slot=?
            """,id,stage,slot);
        notices.reassigned(id,stage,effective,event);
    }

    record Progress(boolean partial,boolean archive,int stage) {}
    Progress advance(Claim claim,boolean accept) {
        int stage=claim.stage();
        if(!accept) return new Progress(false,false,stage);
        var steps=claim.flow().steps();
        var route=frozen(claim.id()).verify(stage,steps,store.school);
        if(steps.stream().filter(s->s.stage()==stage && s.state().equals("pending")).count()>1)
            return new Progress(true,false,stage);
        var role=ApprovalRound.Stage.values()[stage-1];
        var next=new ApprovalRound(role).advance(route);
        boolean archive=next.stage()==ApprovalRound.Stage.APPROVED;
        return new Progress(false,archive,archive?stage:next.stage().ordinal()+1);
    }

    // Check every vote against the version fixed at submission, even after delegation
    // or handover. Changes to the live school policy never rewrite an in-flight round.
    record Frozen(List<Integer> stages,List<FlowRules.Co> co,FlowRules.Required required) {
        void checkStandard() {
            if(!FlowRules.FOUR_STAGES.equals(stages))
                throw conflict("旧单审批路线缺少学校必经岗位。请退回经办人，补齐审批配置后按四级路线重提");
        }
        List<Integer> verify(int stage,List<ClaimAccess.FlowStep> steps,boolean school) {
            if(school) checkStandard();
            return verify(stage,steps);
        }
        List<Integer> verify(int stage,List<ClaimAccess.FlowStep> steps) {
            var main=steps.stream().filter(s->s.kind().equals("primary")).map(ClaimAccess.FlowStep::stage).toList();
            var peers=steps.stream().filter(s->s.kind().equals("co")).map(ClaimAccess.FlowStep::stage).toList();
            required.check(main);
            if(!main.equals(stages) || !main.contains(stage)
                || !peers.equals(co.stream().map(FlowRules.Co::stage).sorted().toList())
                || steps.stream().anyMatch(s->!main.contains(s.stage()) || s.stage()<stage && !s.state().equals("approved")))
                throw conflict("本单冻结的审批岗位或前序签署不完整，无法推进审批");
            return main;
        }
    }
    Frozen frozen(long id) {
        return store.db.query("""
            SELECT s.stages_json,s.co_json,s.required_version,r.stages_json
            FROM campus_flow_snapshot s LEFT JOIN campus_flow_requirement r
              ON r.school_id=s.school_id AND r.version_no=s.required_version
            WHERE s.school_id=1 AND s.revision_id=?
            """,(r,n)->new Frozen(List.of(mapper.readValue(r.getString(1),Integer[].class)),
                List.of(mapper.readValue(r.getString(2),FlowRules.Co[].class)),
                FlowRules.Required.read(mapper,r.getInt(3),r.getString(4))),id).stream()
            .findFirst().orElse(new Frozen(List.of(1,2,3,4),List.of(),FlowRules.Required.ORIGINAL));
    }

    // Called under the same revision lock after writing the final signature.
    void verifyArchive(Claim claim) {
        long id=claim.id();
        var steps=claim.flow().steps();
        if(store.school) {
            if(claim.stage()!=4) throw conflict("学校报账需校领导终审后才能归档");
            frozen(id).verify(claim.stage(),steps,true);
        }
        long added=store.count("""
            SELECT COUNT(*) FROM campus_flow_history WHERE school_id=1 AND module='claim' AND object_id=? AND action_label='报账加签'
            """,id);
        long approvals=store.count("""
            SELECT COUNT(DISTINCT p.actor_id) FROM campus_approval_record p JOIN campus_assignment a
              ON a.school_id=p.school_id AND a.revision_id=p.revision_id AND a.stage=p.stage AND a.slot=p.slot AND a.user_id=p.actor_id
            WHERE p.school_id=1 AND p.revision_id=? AND p.decision='approved' AND p.actor_id<>?
            """,id,claim.submitterId());
        if(added!=steps.stream().filter(s->s.kind().equals("added")).count() || approvals!=steps.size())
            throw conflict("审批岗位或签名不完整，无法归档");
    }
}
