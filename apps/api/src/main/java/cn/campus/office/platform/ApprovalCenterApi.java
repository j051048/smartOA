package cn.campus.office.platform;

import java.sql.Timestamp;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.reimbursement.ApprovalRound;
import static cn.campus.office.platform.OfficeError.*;

@RestController @Profile("local")
@RequestMapping("/api/v1/admin/approval-center")
class ApprovalCenterApi {
    private final OfficeStore store;
    private final ApprovalRouting routing;
    private final FlowTasks flow;
    private final FlowRules rules;
    private static final DateTimeFormatter MINUTE=DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm");
    ApprovalCenterApi(OfficeStore store,ApprovalRouting routing,FlowTasks flow,FlowRules rules) {
        this.rules=rules;
        this.store=store; this.routing=routing; this.flow=flow;
    }

    record Delegate(long id,long unitId,int stage,long userId,long agentId,String start,String end,String reason,String status) {}
    record Change(long id,String action,String actor,String detail,String reason,String at) {}
    record Center(String now,List<ApprovalRouting.Route> routes,List<Delegate> delegates,List<FlowTasks.Task> tasks,
                  List<Change> history,List<FlowRules.Rule> rules,FlowRules.Required required) {}
    static String local(Timestamp time) { return MINUTE.format(time.toInstant().atZone(AnnouncementRules.ZONE)); }
    static Timestamp parse(String time) {
        if(time.length()!=16) throw invalid("请按北京时间填写起止日期和时分");
        try {
            LocalDateTime value=LocalDateTime.parse(time);
            if(value.getYear()<1900 || value.getYear()>9999 || !time.equals(MINUTE.format(value))) throw invalid("日期超出范围");
            return Timestamp.from(value.atZone(AnnouncementRules.ZONE).toInstant());
        } catch(DateTimeException e) { throw invalid("代理日期或时间无效"); }
    }
    private String unitName(long id) {
        return store.db.queryForList("SELECT name FROM campus_org_unit WHERE school_id=1 AND id=?",String.class,id)
            .stream().findFirst().orElseThrow(()->invalid("请选择有效部门"));
    }
    private Account admin(Ticket ticket) {
        var actor=store.writing(ticket.token(),true);
        if(!actor.has("super_admin")) throw forbidden();
        return actor;
    }
    private Timestamp now() { return store.db.queryForObject("SELECT UTC_TIMESTAMP(3)",Timestamp.class); }
    private Center center() {
        var delegates=store.db.query("""
            SELECT id,unit_id,stage,user_id,agent_id,starts_at,ends_at,reason,
              CASE WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN ends_at<=UTC_TIMESTAMP(3) THEN 'expired'
                WHEN starts_at>UTC_TIMESTAMP(3) THEN 'scheduled' ELSE 'active' END
            FROM campus_flow_delegate WHERE school_id=1 ORDER BY id DESC
            """,(r,n)->new Delegate(r.getLong(1),r.getLong(2),r.getInt(3),r.getLong(4),r.getLong(5),
                local(r.getTimestamp(6)),local(r.getTimestamp(7)),r.getString(8),r.getString(9)));
        var history=store.db.query("""
            SELECT id,action_label,actor_name,detail,reason,created_at FROM campus_flow_history
            WHERE school_id=1 ORDER BY id DESC LIMIT 100
            """,(r,n)->new Change(r.getLong(1),r.getString(2),r.getString(3),r.getString(4),r.getString(5),local(r.getTimestamp(6))));
        return new Center(local(now()),routing.routes(),delegates,flow.tasks(),history,rules.all(),rules.required());
    }
    @GetMapping @Transactional(readOnly=true)
    public Center get(@AuthenticationPrincipal Ticket ticket) {
        if(!ticket.user().has("super_admin")) throw forbidden();
        return center();
    }

    @PostMapping("/required") @Transactional
    public Center required(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> data) {
        rules.saveRequired(admin(ticket),data);
        return center();
    }

    @PostMapping("/rules") @Transactional
    public Center saveRule(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> data) {
        rules.save(admin(ticket),data);
        return center();
    }

    @PostMapping("/preview") @Transactional(readOnly=true)
    public FlowRules.Preview preview(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> data) {
        if(!ticket.user().has("super_admin")) throw forbidden();
        return rules.preview(data);
    }

    @PostMapping("/routes") @Transactional
    public Center routes(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> data) {
        var actor=admin(ticket);
        var f=new Fields(data).only("unitId","version","approvers","reason");
        var reason=f.text("reason",200);
        long unit=f.id("unitId");
        var existing=routing.route(unit);
        if(existing.version()!=Budgets.number(f,"version",0,Integer.MAX_VALUE-1)) throw conflict("配置已更新，请刷新后再保存");
        var choices=f.list("approvers",4);
        if(choices.size()!=4) throw invalid("请逐一确认四级审批人");
        var ids=new ArrayList<Long>();
        var detail=new StringJoiner("、");
        for(int i=0;i<4;i++) {
            Long id=choices.get(i)==null ? null : Fields.positive(choices.get(i));
            if(id!=null && ids.contains(id)) throw invalid("四级审批人不能重复");
            ids.add(id);
            if(Objects.equals(existing.approvers().get(i),id)) continue;
            String before=existing.approvers().get(i)==null?"自动":store.user(existing.approvers().get(i)).name();
            String after=id==null?"自动":routing.candidate(id,i+1,unit).name();
            detail.add(ApprovalRound.steps().get(i)+" "+before+" → "+after);
        }
        for(var rule:rules.all()) if(rule.unitId()==unit) FlowRules.checkFixed(rule,ids);
        if(existing.approvers().equals(ids)) throw invalid("审批安排未变化");
        store.db.update("""
            INSERT INTO campus_flow_route(school_id,unit_id,version_no,head_id,finance_id,leader_id,principal_id)
            VALUES(1,?,1,?,?,?,?) ON DUPLICATE KEY UPDATE version_no=version_no+1,head_id=?,finance_id=?,leader_id=?,principal_id=?
            """,unit,ids.get(0),ids.get(1),ids.get(2),ids.get(3),ids.get(0),ids.get(1),ids.get(2),ids.get(3));
        ApprovalRouting.record(store,actor,"审批人调整",unitName(unit)+" · "+detail,reason,"route",unit);
        store.audit(actor.id(),"flow_route",unit);
        return center();
    }

    @PostMapping("/delegates") @Transactional
    public Center delegate(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> data) {
        var actor=admin(ticket);
        var f=new Fields(data).only("unitId","stage","userId","agentId","start","end","reason");
        long unit=f.id("unitId");
        String name=unitName(unit);
        int stage=(int)Budgets.number(f,"stage",1,4);
        var user=routing.candidate(f.id("userId"),stage,unit);
        var agent=routing.candidate(f.id("agentId"),stage,unit);
        if(user.id()==agent.id()) throw invalid("不能委托本人代理");
        var start=parse(f.text("start",16));
        var end=parse(f.text("end",16));
        var reason=f.text("reason",200);
        if(!start.before(end) || !end.after(now())) throw invalid("结束时间必须晚于开始时间及当前时间");
        if(store.count("""
            SELECT COUNT(*) FROM campus_flow_delegate WHERE school_id=1 AND unit_id=? AND revoked_at IS NULL
              AND starts_at<? AND ends_at>? AND (user_id IN (?,?) OR agent_id IN (?,?))
            """,unit,end,start,user.id(),agent.id(),user.id(),agent.id())>0)
            throw conflict("同部门该时段已有重叠代理，不能重复或转委托");
        store.db.update("""
            INSERT INTO campus_flow_delegate(school_id,unit_id,stage,user_id,agent_id,starts_at,ends_at,reason)
            VALUES(1,?,?,?,?,?,?,?)
            """,unit,stage,user.id(),agent.id(),start,end,reason);
        long id=store.insertedId();
        ApprovalRouting.record(store,actor,"设置代理","#"+id+" · "+name+" · "+ApprovalRound.steps().get(stage-1)
            +" · "+user.name()+" → "+agent.name()+" · "+local(start)+" 至 "+local(end),reason,"delegate",id);
        store.audit(actor.id(),"flow_delegate",id);
        flow.synchronize();
        return center();
    }

    @PostMapping("/delegates/{id}/revoke") @Transactional
    public Center revoke(@AuthenticationPrincipal Ticket ticket,@PathVariable long id,@RequestBody Map<String,Object> data) {
        var actor=admin(ticket);
        String reason=new Fields(data).only("reason").text("reason",200);
        if(store.db.update("""
            UPDATE campus_flow_delegate SET revoked_at=UTC_TIMESTAMP(3)
            WHERE school_id=1 AND id=? AND revoked_at IS NULL AND ends_at>UTC_TIMESTAMP(3)
            """,id)!=1) throw conflict("该代理已失效或不存在，请刷新");
        ApprovalRouting.record(store,actor,"撤销代理","临时代理 #"+id,reason,"delegate",id);
        store.audit(actor.id(),"flow_revoke",id);
        flow.synchronize();
        return center();
    }

    @PostMapping("/handover") @Transactional
    public Center handover(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> data) {
        flow.handover(admin(ticket),new Fields(data).only("keys","toId","reason"));
        return center();
    }
}
