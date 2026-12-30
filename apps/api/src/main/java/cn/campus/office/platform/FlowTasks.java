package cn.campus.office.platform;

import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.stream.Collectors;
import org.springframework.context.annotation.Profile;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class FlowTasks {
    private final OfficeStore store;
    private final ApprovalRouting routing;
    private final NoticeService notices;
    private final WxEvents wx;
    private final TransactionTemplate transactions;
    FlowTasks(OfficeStore store,ApprovalRouting routing,NoticeService notices,WxEvents wx,TransactionTemplate transactions) {
        this.store=store; this.routing=routing; this.notices=notices; this.wx=wx; this.transactions=transactions;
    }

    record Task(String key,String module,long objectId,String no,int stage,long unitId,long ownerId,
                long userId,long effectiveId,boolean current,int version,int position,String kind) {
        String slot() { return module+"/"+objectId+"/"+stage+"/"+position; }
        boolean sameRole(Task other) { return stage==other.stage && unitId==other.unitId && userId==other.userId; }
    }
    // Include the last transfer in the optimistic key even if A -> B -> A. Do not advance
    // repair/leave version_no without a corresponding business event.
    List<Task> tasks() {
        return store.db.query("""
            SELECT t.*,(SELECT MAX(h.id) FROM campus_flow_history h
                WHERE h.school_id=1 AND h.module=t.business AND h.object_id=t.oid) AS change_id
            FROM (
              SELECT 'claim' AS business,c.id AS oid,CONVERT(c.claim_no USING utf8mb4) AS doc_no,a.stage,
                     c.unit_id,c.submitter_id AS owner_id,a.principal_id AS original_id,a.user_id AS effective_id,
                     a.stage=c.current_stage AS actionable,c.lock_version+1 AS ver,a.delegate_id,a.slot,a.kind
              FROM campus_claim_revision c JOIN campus_flow_assignment a ON a.school_id=c.school_id AND a.revision_id=c.id
              WHERE c.school_id=1 AND c.state='in_review' AND a.stage>=c.current_stage AND NOT a.signed
              UNION ALL
              SELECT 'leave',l.id,CONVERT(l.leave_no USING utf8mb4),COALESCE(s.stage,1),l.unit_id,l.owner_id,
                     COALESCE(s.user_id,l.approver_id),COALESCE(d.agent_id,s.user_id,l.approver_id),
                     l.state<>'approved' AND COALESCE(s.stage,1)=COALESCE(p.current_stage,1),l.version_no,d.id,0,'primary'
              FROM campus_leave l LEFT JOIN campus_leave_plan p ON p.school_id=l.school_id AND p.leave_id=l.id
                AND p.revision_no=l.revision_no
              LEFT JOIN campus_leave_step s ON s.school_id=l.school_id AND s.leave_id=l.id AND s.revision_no=l.revision_no
              LEFT JOIN campus_flow_active d ON d.school_id=l.school_id AND d.unit_id=l.unit_id
                AND d.stage=COALESCE(s.stage,1) AND d.user_id=COALESCE(s.user_id,l.approver_id)
                AND d.agent_id<>l.owner_id AND l.state IN ('pending','closing') AND d.stage=COALESCE(p.current_stage,1)
                AND NOT EXISTS (SELECT 1 FROM campus_leave_step t WHERE t.school_id=l.school_id AND t.leave_id=l.id
                    AND t.revision_no=l.revision_no AND t.stage<>d.stage AND (t.user_id=d.agent_id OR t.signed_by=d.agent_id))
              WHERE l.school_id=1 AND l.state IN ('pending','approved','closing')
                AND (COALESCE(s.stage,1)=1 OR (l.state='pending' AND s.signed_by IS NULL))
              UNION ALL
              SELECT 'repair',r.id,CONVERT(r.repair_no USING utf8mb4),1,r.unit_id,r.owner_id,f.user_id,
                     COALESCE(d.agent_id,f.user_id),r.state='pricing',r.version_no,d.id,0,'primary'
              FROM campus_repair r JOIN campus_flow_repair f ON f.school_id=r.school_id AND f.repair_id=r.id
              LEFT JOIN campus_flow_active d ON d.school_id=r.school_id AND d.unit_id=r.unit_id AND d.stage=1
                AND d.user_id=f.user_id AND d.agent_id<>r.owner_id AND d.agent_id<>r.provider_id AND r.state='pricing'
              WHERE r.school_id=1 AND (r.state='pricing' OR (r.state='paused' AND r.prior_state='pricing'))
            ) t ORDER BY t.actionable DESC,t.oid DESC,t.business,t.stage,t.slot
            """,(r,n)->{
            String row=r.getString(1)+"/"+r.getLong(2)+"/"+r.getInt(4)+"/"+r.getLong(7)+"/"+r.getLong(8)
                +"/"+r.getInt(10)+"/"+r.getLong(11)+"/"+r.getLong(12)+"/"+r.getLong(14);
            String key=Base64.getUrlEncoder().withoutPadding().encodeToString(OfficeStore.digest(row.getBytes(StandardCharsets.UTF_8)));
            return new Task(key,r.getString(1),r.getLong(2),r.getString(3),r.getInt(4),r.getLong(5),r.getLong(6),
                r.getLong(7),r.getLong(8),r.getBoolean(9),r.getInt(10),r.getInt(12),r.getString(13));
        });
    }
    private void remind(Task task,long event) {
        if(!task.current()) return;
        if(task.module().equals("claim")) notices.reassigned(task.objectId(),task.stage(),task.effectiveId(),event);
        else wx.reassigned(task.module(),task.objectId(),task.effectiveId(),event);
    }

    private int transferLeave(Task task,Account target) {
        long id=task.objectId();
        if(store.count("""
            SELECT COUNT(*) FROM campus_leave_step s JOIN campus_leave l
            ON l.school_id=s.school_id AND l.id=s.leave_id AND l.revision_no=s.revision_no
            WHERE s.school_id=1 AND s.leave_id=? AND s.stage<>? AND (s.user_id=? OR s.signed_by=?)
            """,id,task.stage(),target.id(),target.id())>0) throw conflict("接收人已承担其他请假审批节点");
        int changed=store.db.update("""
            UPDATE campus_leave_step s JOIN campus_leave l
            ON l.school_id=s.school_id AND l.id=s.leave_id AND l.revision_no=s.revision_no
            SET s.user_id=?,s.actor_name=? WHERE s.school_id=1 AND s.leave_id=? AND s.stage=? AND s.user_id=?
            """,target.id(),target.name(),id,task.stage(),task.userId());
        if(!task.current() && task.stage()!=1) return changed;
        int assigned=store.db.update("""
            UPDATE campus_leave SET approver_id=?,approver=? WHERE school_id=1 AND id=? AND approver_id=?
            """,target.id(),target.name(),id,task.userId());
        return task.current()?assigned:Math.max(changed,assigned);
    }

    void handover(Account admin,Fields f) {
        var selected=f.list("keys",100);
        String reason=f.text("reason",200);
        var before=tasks();
        var pending=before.stream().collect(Collectors.toMap(Task::key,t->t));
        var chosen=new ArrayList<Task>();
        for(Object key:selected) {
            if(!(key instanceof String s) || s.length()!=43) throw invalid("请重新选择在途节点");
            Task task=pending.remove(key);
            if(task==null) throw conflict("节点已变化或重复勾选，请刷新在途单据");
            if(!chosen.isEmpty() && !chosen.getFirst().sameRole(task)) throw invalid("一次只能交接同部门、同岗位、同一负责人的单据");
            chosen.add(task);
        }
        var first=chosen.getFirst();
        var target=routing.candidate(f.id("toId"),first.stage(),first.unitId());
        var source=store.user(first.userId());
        if(target.id()==source.id()) throw invalid("接收人不能是原负责人");
        var changes=new HashMap<String,Long>();
        for(Task task:chosen) {
            if(target.id()==task.ownerId()) throw conflict(task.no()+" 不能交接给申请人");
            long id=task.objectId();
            if(task.module().equals("claim") && store.count("""
                SELECT COUNT(*) FROM campus_flow_assignment
                WHERE school_id=1 AND revision_id=? AND (stage<>? OR slot<>?) AND (principal_id=? OR user_id=?)
                """,id,task.stage(),task.position(),target.id(),target.id())>0) throw conflict(task.no()+" 接收人已承担其他审批节点");
            if(task.module().equals("claim") && store.count("""
                SELECT COUNT(*) FROM campus_finance_handover WHERE school_id=1 AND revision_id=? AND to_id=?
                """,id,target.id())>0) throw conflict(task.no()+" 接收人已承担财务风险跟进");
            int count=switch(task.module()) {
                case "claim" -> store.db.update("""
                    UPDATE campus_assignment SET user_id=?,actor_name=?
                    WHERE school_id=1 AND revision_id=? AND stage=? AND slot=? AND user_id=?
                    """,target.id(),target.name(),id,task.stage(),task.position(),source.id());
                case "leave" -> transferLeave(task,target);
                case "repair" -> store.db.update("""
                    UPDATE campus_flow_repair SET user_id=? WHERE school_id=1 AND repair_id=? AND user_id=?
                    """,target.id(),id,source.id());
                default -> throw invalid("不支持交接的业务");
            };
            if(count!=1) throw conflict("节点已变化，请刷新");
            if(task.module().equals("claim"))
                store.db.update("UPDATE campus_claim_revision SET lock_version=lock_version+1 WHERE school_id=1 AND id=?",id);
            long event=ApprovalRouting.record(store,admin,"在途交接",task.no()+" · 第 "+task.stage()+" 级 · "
                +source.name()+"（"+source.username()+"） → "+target.name()+"（"+target.username()+"）",reason,task.module(),id);
            changes.put(task.module()+"/"+id,event);
            store.audit(admin.id(),"handover_"+task.module(),id);
        }
        // Moving a future claim stage may remove a conflict for the current stage's proxy.
        var prior=before.stream().filter(Task::current).collect(Collectors.toMap(Task::slot,Task::effectiveId));
        for(Task item:tasks()) {
            Long event=changes.get(item.module()+"/"+item.objectId());
            if(event!=null && item.current() && !Objects.equals(prior.get(item.slot()),item.effectiveId())) remind(item,event);
        }
    }

    private static final String ACTIVE="(revoked_at IS NULL AND starts_at<=UTC_TIMESTAMP(3) AND ends_at>UTC_TIMESTAMP(3))";
    private static final String DUE=" FROM campus_flow_delegate WHERE school_id=1 AND notified<>"+ACTIVE;
    @Scheduled(fixedDelay=5000,initialDelay=3000)
    public void tick() {
        if(store.count("SELECT COUNT(*)"+DUE)==0) return;
        transactions.executeWithoutResult(status->{
            store.db.queryForObject("SELECT id FROM campus_school WHERE id=1 FOR UPDATE",Long.class);
            synchronize();
        });
    }

    // The school write lock serializes these transitions with submissions, edits and decisions.
    void synchronize() {
        record Transition(long id,long unit,int stage,long source,long agent,boolean active) {}
        var transitions=store.db.query("SELECT id,unit_id,stage,user_id,agent_id,"+ACTIVE+DUE+" ORDER BY id",
            (r,n)->new Transition(r.getLong(1),r.getLong(2),r.getInt(3),r.getLong(4),r.getLong(5),r.getBoolean(6)));
        if(transitions.isEmpty()) return;
        var items=tasks();
        Set<String> notified=new HashSet<>();
        for(var d:transitions) {
            store.db.update("UPDATE campus_flow_delegate SET notified=? WHERE school_id=1 AND id=?",d.active,d.id);
            long event=ApprovalRouting.record(store,null,d.active?"代理生效":"代理结束","临时代理 #"+d.id,
                "按当前有效审批人更新待办","delegate",d.id);
            for(Task item:items) {
                if(item.unitId()!=d.unit || item.stage()!=d.stage || item.userId()!=d.source) continue;
                if(item.ownerId()==d.agent) continue;
                if((d.active ? item.effectiveId()==d.agent : item.effectiveId()!=d.agent) && notified.add(item.slot()))
                    remind(item,event);
            }
        }
    }
}
