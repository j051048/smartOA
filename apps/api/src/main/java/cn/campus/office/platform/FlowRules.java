package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.reimbursement.ApprovalRound;
import static cn.campus.office.reimbursement.MaterialPolicy.*;
import static cn.campus.office.platform.OfficeError.*;

/** Branches are resolved only at submission. The assignment and policy snapshot belong to the revision. */
@Service @Profile("local")
class FlowRules {
    static final List<Integer> FOUR_STAGES=List.of(1,2,3,4);
    private final OfficeStore store;
    private final ApprovalRouting routing;
    private final ObjectMapper mapper;
    FlowRules(OfficeStore store,ApprovalRouting routing,ObjectMapper mapper) {
        this.store=store; this.routing=routing; this.mapper=mapper;
    }
    private static boolean validStages(List<Integer> stages) {
        return stages.containsAll(List.of(1,2)) && stages.getFirst()==1 && stages.getLast()<=4
            && stages.equals(stages.stream().distinct().sorted().toList());
    }
    static List<Integer> parseStages(Fields f) {
        var stages=f.list("stages",4).stream().map(x->{
            long stage=Fields.positive(x);
            if(stage>4) throw invalid("审批岗位无效");
            return (int)stage;
        }).toList();
        if(!validStages(stages)) throw invalid("部门与财务必须审批，请按岗位顺序选择，不能重复");
        return stages;
    }

    /** Only primary stages count. Extra signatures and delegated roles cannot fill a missing stage. */
    record Required(int version,List<Integer> stages) {
        static final Required ORIGINAL=new Required(0,List.of(1,2));
        Required effective(boolean school) {
            return school && !FOUR_STAGES.equals(stages) ? new Required(version,FOUR_STAGES) : this;
        }
        static Required read(ObjectMapper mapper,int version,String json) {
            if(version==0) return ORIGINAL;
            if(json==null) throw conflict("找不到本单的必经岗位版本，请联系管理员");
            var stages=List.of(mapper.readValue(json,Integer[].class));
            if(!validStages(stages)) throw conflict("必经岗位配置异常，请联系管理员");
            return new Required(version,stages);
        }
        String names() {
            return String.join("、",stages.stream().map(i->ApprovalRound.steps().get(i-1)).toList());
        }
        void check(List<Integer> primary) {
            if(!validStages(primary) || !primary.containsAll(stages))
                throw conflict("审批路径不满足学校必经岗位（"+names()+"），请联系管理员调整规则");
        }
        void checkEnabled(List<Rule> rules) {
            var invalid=rules.stream().filter(r->r.enabled && !r.stages.containsAll(stages)).toList();
            if(invalid.isEmpty()) return;
            String examples=String.join("、",invalid.stream().limit(8).map(r->"#"+r.id+"「"+r.name+"」").toList());
            throw conflict("有 "+invalid.size()+" 条启用规则缺少必经岗位，请先调整或停用。"+examples+(invalid.size()>8?"等":""));
        }
    }
    private Required storedRequirement() {
        return store.db.query("""
            SELECT version_no,stages_json FROM campus_flow_requirement WHERE school_id=1 ORDER BY version_no DESC LIMIT 1
            """,(r,n)->Required.read(mapper,r.getInt(1),r.getString(2))).stream().findFirst().orElse(Required.ORIGINAL);
    }
    Required required() {
        return storedRequirement().effective(store.school);
    }
    // Upgraded schools may have an older two/three-role minimum. Never reinterpret an
    // archived version. Append the school standard only with a successful new submission.
    private int versionForSubmission(Plan plan) {
        var effective=plan.required.effective(store.school);
        effective.check(plan.rule.stages);
        if(!store.school) return effective.version;
        var saved=storedRequirement();
        if(saved.stages.equals(FOUR_STAGES)) return saved.version;
        int version=saved.version+1;
        try {
            store.db.update("INSERT INTO campus_flow_requirement(school_id,version_no,stages_json) VALUES(1,?,?)",
                version,mapper.writeValueAsString(FOUR_STAGES));
        } catch(DuplicateKeyException concurrent) {
            // Another teacher can submit the first school claim at the same time.
            var winner=store.db.queryForObject("""
                SELECT stages_json FROM campus_flow_requirement WHERE school_id=1 AND version_no=? FOR SHARE
                """,String.class,version);
            if(!Required.read(mapper,version,winner).stages.equals(FOUR_STAGES))
                throw conflict("学校必经岗位已变更，请刷新后重新提交");
        }
        return version;
    }
    // The school's exclusive directory lock serializes this with rule saves and submissions.
    void saveRequired(Account actor,Map<String,Object> body) {
        if(store.school) throw conflict("学校模式固定部门、财务、分管领导和校领导四级审批，不能调整必经岗位");
        var f=new Fields(body).only("version","stages","reason");
        String reason=f.text("reason",200);
        var previous=required();
        if(previous.version!=Budgets.number(f,"version",0,Integer.MAX_VALUE-1))
            throw conflict("学校必经岗位已更新，请刷新后重试");
        var next=new Required(previous.version+1,parseStages(f));
        if(previous.stages.equals(next.stages)) throw invalid("必经岗位未变化");
        next.checkEnabled(all());
        store.db.update("INSERT INTO campus_flow_requirement(school_id,version_no,stages_json) VALUES(1,?,?)",
            next.version,mapper.writeValueAsString(next.stages));
        ApprovalRouting.record(store,actor,"调整必经岗位","V"+previous.version+" "+previous.names()+" → V"+next.version+" "+next.names(),
            reason,"required",next.version);
        store.audit(actor.id(),"flow_required",next.version);
    }

    record Co(int stage,long userId) {}
    record Rule(long id,int version,long unitId,String name,boolean enabled,String category,
                long minCents,Long maxCents,List<Integer> stages,List<Co> coSigners) {
        boolean matches(long unit,String type,long amount) {
            return enabled && unitId==unit && (category.equals("*") || category.equals(type))
                && minCents<=amount && (maxCents==null || amount<maxCents);
        }
        boolean overlaps(Rule other) {
            return enabled && other.enabled && id!=other.id && unitId==other.unitId && category.equals(other.category)
                && (other.maxCents==null || minCents<other.maxCents) && (maxCents==null || other.minCents<maxCents);
        }
        static Rule parse(Fields f) {
            long id=Budgets.number(f,"id",0,Long.MAX_VALUE);
            int version=(int)Budgets.number(f,"version",0,Integer.MAX_VALUE-1);
            if((id==0)!=(version==0)) throw invalid("请核对规则版本");
            String category=f.text("category",32);
            if(!category.equals("*") && !CATEGORIES.contains(category)) throw invalid("请选择报账类别");
            long min=Budgets.number(f,"minCents",0,MAX_CENTS);
            if(!f.data().containsKey("maxCents")) throw invalid("请确认金额上限");
            Long max=f.data().get("maxCents")==null?null:Budgets.number(f,"maxCents",Math.max(2,min+1),MAX_CENTS+1);
            var stages=parseStages(f);
            if(!(f.data().get("coSigners") instanceof List<?> entries) || entries.size()>8)
                throw invalid("额外会签人最多 8 名");
            var co=new ArrayList<Co>();
            var reserved=new HashSet<Long>();
            for(Object entry:entries) {
                var item=Budgets.fields(entry,"stage","userId");
                int stage=(int)Budgets.number(item,"stage",1,4);
                long user=item.id("userId");
                if(!stages.contains(stage) || !reserved.add(user)) throw invalid("请核对会签岗位，同一人只能签一次");
                co.add(new Co(stage,user));
            }
            return new Rule(id,version,f.id("unitId"),f.text("name",40),f.flag("enabled"),category,min,max,stages,List.copyOf(co));
        }
    }
    record Step(int stage,long userId,String name,String kind) {}
    record Preview(String ruleName,List<Step> steps) {}
    record Plan(Rule rule,List<Step> steps,Required required) {}

    private static final String SELECT="""
        SELECT id,version_no,unit_id,name,enabled,category,min_cents,max_cents,stages_json,co_json
        FROM campus_flow_rule WHERE school_id=1
        """;
    private List<Rule> read(String filter,Object... args) {
        return store.db.query(SELECT+filter+" ORDER BY id DESC",(r,n)->new Rule(r.getLong(1),r.getInt(2),r.getLong(3),
            r.getString(4),r.getBoolean(5),r.getString(6),r.getLong(7),r.getObject(8,Long.class),
            List.of(mapper.readValue(r.getString(9),Integer[].class)),List.of(mapper.readValue(r.getString(10),Co[].class))),args);
    }
    List<Rule> all() { return read(""); }
    static Rule match(List<Rule> rules,long unit,String type,long amount) {
        return rules.stream().filter(r->r.matches(unit,type,amount))
            .min(Comparator.comparing(r->r.category.equals("*")))
            .orElseGet(()->new Rule(0,0,unit,"默认四级审批",true,"*",0,null,FOUR_STAGES,List.of()));
    }
    static void checkFixed(Rule r,List<Long> fixed) {
        if(!r.enabled) return;
        for(var co:r.coSigners) for(int stage:r.stages)
            if(Objects.equals(fixed.get(stage-1),co.userId))
                throw conflict("规则「"+r.name+"」的会签人与指定主审重复，请调整后保存");
    }
    void save(Account actor,Map<String,Object> body) {
        var f=new Fields(body).only("id","version","unitId","name","enabled","category","minCents","maxCents","stages","coSigners","reason");
        String reason=f.text("reason",200);
        var rule=Rule.parse(f);
        var route=routing.route(rule.unitId);
        var rows=read(" AND unit_id=?",rule.unitId);
        if(rule.id!=0 && rows.stream().noneMatch(r->r.id==rule.id && r.version==rule.version))
            throw conflict("规则已更新或部门不一致，请刷新后再编辑");
        checkFixed(rule,route.approvers());
        if(rule.enabled) {
            for(var co:rule.coSigners) routing.candidate(co.userId,co.stage,rule.unitId);
            plan(new Account(0,"","",rule.unitId,"",List.of("teacher"),true),store.accounts(null),route.approvers(),rule,required());
            for(var row:rows) if(rule.overlaps(row)) throw conflict("金额区间与「"+row.name+"」重叠，请调整金额或停用旧规则");
        }
        String stages=mapper.writeValueAsString(rule.stages),co=mapper.writeValueAsString(rule.coSigners);
        long id=rule.id;
        if(id==0) {
            store.db.update("""
                INSERT INTO campus_flow_rule(school_id,unit_id,version_no,name,enabled,category,min_cents,max_cents,stages_json,co_json)
                VALUES(1,?,1,?,?,?,?,?,?,?)
                """,rule.unitId,rule.name,rule.enabled,rule.category,rule.minCents,rule.maxCents,stages,co);
            id=store.insertedId();
        } else if(store.db.update("""
            UPDATE campus_flow_rule SET version_no=version_no+1,name=?,enabled=?,category=?,min_cents=?,max_cents=?,stages_json=?,co_json=?
            WHERE school_id=1 AND id=? AND unit_id=? AND version_no=?
            """,rule.name,rule.enabled,rule.category,rule.minCents,rule.maxCents,stages,co,id,rule.unitId,rule.version)!=1)
            throw conflict("规则已更新，请刷新");
        String detail="#"+id+" v"+(rule.version+1)+" · "+rule.name+" · 部门 "+rule.unitId+" · "+rule.category
            +" · ["+rule.minCents+","+(rule.maxCents==null?"不限":rule.maxCents)+") 分 · 岗位 "+stages+" · 会签 "+co;
        ApprovalRouting.record(store,actor,rule.enabled?"启用审批规则":"停用审批规则",detail,reason,"rule",id);
        store.audit(actor.id(),"flow_rule",id);
    }

    Plan resolve(Account owner,String category,long cents) {
        var rules=read(" AND unit_id=? AND enabled=1 AND category IN ('*',?) AND min_cents<=? AND (max_cents IS NULL OR max_cents>?)",
            owner.unitId(),category,cents,cents);
        return plan(owner,store.accounts(null),routing.route(owner.unitId()).approvers(),match(rules,owner.unitId(),category,cents),required());
    }
    static Plan plan(Account owner,List<Account> staff,List<Long> fixed,Rule rule,Required required) {
        required.check(rule.stages);
        var reserved=new HashMap<Long,Account>();
        for(var co:rule.coSigners) {
            var person=staff.stream().filter(p->p.id()==co.userId && p.id()!=owner.id() && Routing.qualified(p,co.stage,owner.unitId()))
                .findFirst().orElseThrow(()->conflict("会签人已离岗或为申请人，请联系管理员调整规则"));
            reserved.put(co.userId,person);
        }
        var primary=Routing.assign(owner,staff,fixed,rule.stages,reserved.keySet()).iterator();
        var steps=new ArrayList<Step>();
        for(int stage:rule.stages) {
            var p=primary.next();
            steps.add(new Step(stage,p.id(),p.name(),"primary"));
            for(var co:rule.coSigners) if(co.stage==stage)
                steps.add(new Step(stage,co.userId,reserved.get(co.userId).name(),"co"));
        }
        return new Plan(rule,steps,required);
    }
    Preview preview(Map<String,Object> body) {
        var f=new Fields(body).only("ownerId","amountCents","category");
        var owner=store.user(f.id("ownerId"));
        String category=f.text("category",32);
        if(!owner.enabled() || !owner.has("teacher") || !CATEGORIES.contains(category)) throw invalid("请选在岗教师和报账类别");
        var plan=resolve(owner,category,Budgets.number(f,"amountCents",1,MAX_CENTS));
        return new Preview(plan.rule.name,plan.steps);
    }
    void freeze(long id,Plan plan) {
        var r=plan.rule;
        int requirement=versionForSubmission(plan);
        store.db.update("""
            INSERT INTO campus_flow_snapshot(school_id,revision_id,rule_id,version_no,rule_name,stages_json,co_json,required_version)
            VALUES(1,?,?,?,?,?,?,?)
            """,id,r.id==0?null:r.id,r.version,r.name,mapper.writeValueAsString(r.stages),mapper.writeValueAsString(r.coSigners),
            requirement);
        int slot=0;
        for(var step:plan.steps) {
            slot=step.kind.equals("primary")?0:slot+1;
            store.db.update("""
                INSERT INTO campus_assignment(school_id,revision_id,stage,user_id,actor_name,slot,kind)
                VALUES(1,?,?,?,?,?,?)
                """,id,step.stage,step.userId,step.name,slot,step.kind);
        }
    }
}
