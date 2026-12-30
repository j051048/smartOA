package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.ModelSettings.*;
import cn.campus.office.platform.QualityReview.*;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class QualityService {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final ModelSettings settings;
    private final QualitySamples samples;

    QualityService(OfficeStore store,ObjectMapper json,ModelSettings settings,QualitySamples samples) {
        this.store=store; this.db=store.db; this.json=json; this.settings=settings; this.samples=samples;
    }

    record Version(long version,String actor,String reason,String createdAt,boolean available,String models) {}
    record Center(QualitySamples.Dataset dataset,List<Run> runs,List<Version> versions,List<Reference> references) {}
    private static final String QUERY="""
        SELECT q.id,q.actor_id,u.display_name,q.created_at,q.dataset_digest,q.plan_json,q.results_json,q.state,q.message,q.ack_reason
        FROM campus_quality_run q JOIN campus_user u ON u.school_id=q.school_id AND u.id=q.actor_id WHERE q.school_id=1
        """;
    private List<Row> rows(String suffix,Object... args) {
        return db.query(QUERY+" "+suffix,(r,n)->new Row(r.getLong(1),r.getLong(2),r.getString(3),
            r.getTimestamp(4).toInstant().toString(),r.getString(5),json.readValue(r.getString(6),Plan.class),
            json.readValue(r.getString(7),new TypeReference<List<Result>>(){}),r.getString(8),r.getString(9),r.getString(10)),args);
    }
    Row row(long id) {
        return rows("AND q.id=?",id).stream().findFirst().orElseThrow(OfficeError::missing);
    }
    private Policy recovery(Revision current,Policy past) {
        var restored=new Policy(current.policy().monthlyCents(),past.providers(),past.routes());
        if(restored.equals(current.policy()) || past.providers().stream().anyMatch(p->p.enabled()&&!settings.authorized(p))) return null;
        return restored;
    }
    Center center() {
        if(settings.companyManaged())return new Center(samples.read(),List.of(),List.of(),List.of());
        var revision=settings.current();
        var versions=db.query("""
            SELECT m.version_no,u.display_name,m.reason,m.created_at,m.policy_json FROM campus_model_policy m
            JOIN campus_user u ON u.school_id=m.school_id AND u.id=m.actor_id WHERE m.school_id=1
            ORDER BY m.version_no DESC LIMIT 20
            """,(r,n)->{
                var policy=json.readValue(r.getString(5),Policy.class);
                return new Version(r.getLong(1),r.getString(2),r.getString(3),r.getTimestamp(4).toInstant().toString(),
                    r.getLong(1)<revision.version() && recovery(revision,policy)!=null,
                    String.join(" · ",policy.providers().stream().map(p->p.name()+" / "+p.model()+(p.enabled()?"":"（停用）")).toList()));
            });
        var runs=new ArrayList<>(rows("ORDER BY q.id DESC LIMIT 20"));
        if(runs.size()==20) runs.addAll(rows("AND q.id<? AND q.state IN ('ALERT','FAILED') AND q.ack_reason IS NULL ORDER BY q.id DESC LIMIT 50",
            runs.getLast().id()));
        var refs=settings.references(revision).entrySet().stream().map(e->
            new Reference(e.getKey(),e.getValue().slot(),e.getValue().model())).toList();
        return new Center(samples.read(),runs.stream().map(r->r.render(false)).toList(),versions,refs);
    }
    void requireLocalModelAdmin(){
        if(settings.companyManaged())throw forbidden();
    }

    // Both sides consume the live budget, even if the submitted draft proposes a higher ceiling.
    Binding bind(Revision current,Provider provider) {
        var binding=settings.bind(new Revision(current.version(),new Policy(current.policy().monthlyCents(),List.of(provider),List.of())),provider.slot());
        if(binding==null) throw conflict("请先配置并启用获授权的模型");
        return binding;
    }
    private static void same(long version,Revision current) {
        if(version!=current.version()) throw conflict("配置版本已变化，请刷新后重试");
    }
    private QualitySamples.Dataset dataset(String digest) {
        var data=samples.read();
        if(!digest.equals(data.digest())) throw conflict("标准集已变化，请重新核对样本并评测");
        return data;
    }

    @SuppressWarnings("unchecked")
    Run start(OfficeStore.Account actor,Map<String,Object> body) {
        var f=new Fields(body);
        var current=settings.current();
        var refs=settings.references(current);
        Map<String,Provider> targets;
        Policy proposal=null;
        String reason;
        if(body.containsKey("config")) {
            f.only("dataset","config");
            if(!(body.get("config") instanceof Map<?,?> config)) throw invalid("请核对草案");
            var draft=settings.draft(actor,(Map<String,Object>)config);
            proposal=draft.policy();
            reason=draft.reason();
            targets=ModelSettings.changes(refs,proposal);
        } else {
            f.only("dataset","version","scene","slot","model");
            same(f.id("version"),current);
            var scene=f.text("scene",16);
            if(!ModelSettings.SCENES.contains(scene) && !"all".equals(scene)) throw invalid("场景无效");
            var provider=current.policy().bySlot(f.text("slot",16));
            var candidate=new Provider(provider.slot(),provider.name(),f.text("model",128),provider.enabled(),provider.inputPrice(),provider.outputPrice());
            if(!provider.enabled() || !settings.authorized(candidate)) throw invalid("请选择已启用的供应商和获授权的型号");
            reason="手动模型对比";
            targets=new LinkedHashMap<>();
            for(var route:current.policy().routes()) {
                var key=route.scene();
                if(!"all".equals(scene) && !key.equals(scene)) continue;
                if(settings.permitted(key) && settings.route(key)!=null && refs.containsKey(key) && !ModelSettings.same(refs.get(key),candidate))
                    targets.put(key,candidate);
            }
        }
        if(targets.isEmpty()) throw conflict("请选择与在用型号不同的候选模型以及可用场景");
        var data=dataset(f.text("dataset",64));
        var pairs=new ArrayList<Pair>();
        for(var key:targets.keySet()) {
            if(!settings.permitted(key)) throw conflict("场景未获部署授权");
            pairs.add(new Pair(key,bind(current,refs.get(key)),bind(current,targets.get(key))));
        }
        var tests=data.active().stream().filter(s->targets.containsKey(s.scene())).toList();
        for(var key:targets.keySet()) {
            if(tests.stream().filter(s->s.scene().equals(key)).map(QualitySamples.Sample::expected).distinct().count()!=2)
                throw conflict("每个场景都需要专项与常规样本");
        }
        var plan=new Plan(current,proposal,reason,pairs,tests);
        var open=rows("AND q.state IN ('QUEUED','RUNNING') LIMIT 1");
        if(!open.isEmpty()) {
            var prior=open.getFirst();
            if(prior.owner()==actor.id() && prior.plan().equals(plan) && prior.dataset().equals(data.digest())) return prior.render(true);
            throw conflict("已有评测在进行，请稍后重试");
        }
        // A fast failure or a cached transport can finish between a double click and its replay.
        var recent=rows("AND q.created_at>TIMESTAMPADD(SECOND,-5,UTC_TIMESTAMP(3)) ORDER BY q.id DESC LIMIT 1");
        if(!recent.isEmpty()) {
            var previous=recent.getFirst();
            if(previous.owner()==actor.id() && previous.dataset().equals(data.digest()) && previous.plan().equals(plan))
                return previous.render(true);
        }
        db.update("""
            INSERT INTO campus_quality_run(school_id,actor_id,version_no,dataset_digest,plan_json,results_json,state)
            VALUES(1,?,?,?,?,JSON_ARRAY(),'QUEUED')
            """,actor.id(),current.version(),data.digest(),json.writeValueAsString(plan));
        var id=store.insertedId();
        store.audit(actor.id(),"quality_start",id);
        return row(id).render(true);
    }

    Binding recheck(Row row,Pair pair,Binding saved) {
        var current=settings.current();
        if(!current.equals(row.plan().base()) || !settings.permitted(pair.scene()) ||
            !saved.equals(bind(current,saved.provider()))) throw conflict("评测配置已失效");
        if(store.count("SELECT COUNT(*) FROM campus_quality_run WHERE school_id=1 AND id=? AND state='RUNNING'",row.id())!=1)
            throw conflict("任务已终止");
        dataset(row.dataset());
        return saved;
    }
    Config publish(OfficeStore.Account actor,Map<String,Object> body) {
        var f=new Fields(body).only("version","id");
        var current=settings.current();
        same(f.id("version"),current);
        var row=row(f.id("id"));
        var plan=row.plan();
        if(!row.state().equals("PASSED") || plan.upgrade()==null || !current.equals(plan.base()))
            throw conflict("只能发布当前版本已通过的升级评测");
        var tests=dataset(row.dataset()).active().stream().filter(s->plan.pairs().stream().anyMatch(p->p.scene().equals(s.scene()))).toList();
        if(!tests.equals(plan.samples()) || row.results().size()!=2*tests.size() || !QualityReview.alert(row.items()).isEmpty())
            throw conflict("评测结果与当前样本不符");
        var refs=settings.references(current);
        var changes=ModelSettings.changes(refs,plan.upgrade());
        if(changes.size()!=plan.pairs().size()) throw conflict("升级范围已变化");
        for(var p:plan.pairs()) {
            if(!settings.permitted(p.scene()) || !p.candidate().provider().equals(changes.get(p.scene()))
                || !p.baseline().provider().equals(refs.get(p.scene()))
                || !p.candidate().equals(bind(current,p.candidate().provider())) || !p.baseline().equals(bind(current,p.baseline().provider())))
                throw conflict("模型连接或授权已变化，请重新评测");
        }
        if(store.count("SELECT COUNT(*) FROM campus_quality_run WHERE school_id=1 AND version_no=? AND id>?",current.version(),row.id())!=0)
            throw conflict("已有更新的评测，请核对最新结果");
        var changed=db.update("""
            UPDATE campus_quality_run SET state='PUBLISHED',message='已通过评测并发布'
            WHERE school_id=1 AND id=? AND state='PASSED' AND created_at>TIMESTAMPADD(HOUR,-24,UTC_TIMESTAMP(3))
            """,row.id());
        if(changed!=1) throw conflict("升级评测已过期，请重新评测");
        var config=settings.apply(actor,new ChangeSet(current,plan.upgrade(),plan.reason()));
        store.audit(actor.id(),"quality_publish",row.id());
        return config;
    }
    Config rollback(OfficeStore.Account actor,Map<String,Object> body) {
        var f=new Fields(body).only("version","target","reason");
        var current=settings.current();
        same(f.id("version"),current);
        long target=f.id("target");
        if(target>=current.version()) throw invalid("请选择历史版本");
        var previous=db.query("SELECT policy_json FROM campus_model_policy WHERE school_id=1 AND version_no=?",
            (r,n)->json.readValue(r.getString(1),Policy.class),target).stream().findFirst().orElseThrow(OfficeError::missing);
        var policy=recovery(current,previous);
        if(policy==null) throw conflict("此版本没有可恢复的变更或原模型已不在授权清单中");
        var prefix="回退至 V"+target+" · ";
        var config=settings.apply(actor,new ChangeSet(current,policy,prefix+f.text("reason",160-prefix.length())));
        store.audit(actor.id(),"quality_rollback",target);
        return config;
    }
    void acknowledge(OfficeStore.Account actor,Map<String,Object> body) {
        var f=new Fields(body).only("id","reason");
        long id=f.id("id");
        int changed=db.update("""
            UPDATE campus_quality_run SET ack_reason=?,ack_actor=?
            WHERE school_id=1 AND id=? AND state IN ('ALERT','FAILED') AND ack_reason IS NULL
            """,f.text("reason",160),actor.id(),id);
        if(changed!=1) throw conflict("请刷新并选择待处理的预警");
        store.audit(actor.id(),"quality_ack",id);
    }
}
