package cn.campus.office.platform;

import java.math.BigDecimal;
import java.util.*;
import cn.campus.office.ai.CampusAiProvider.Advice;
import cn.campus.office.platform.ModelSettings.*;
import cn.campus.office.platform.QualitySamples.Sample;

/** Adapted from Nexus accounting agent.baseline.confusion_metrics and quality.benchmarks.
 * Positive means a specific check was requested. Failed inferences are never true negatives. */
final class QualityReview {
    private QualityReview() {}
    static final Map<String,String> NAMES=Map.of("guide","报账引导","contract","合同风险","voucher","票据异常","supplement","材料补正");
    record Pair(String scene,Binding baseline,Binding candidate) {}
    record Plan(Revision base,Policy upgrade,String reason,List<Pair> pairs,List<Sample> samples) {}
    record Result(String slot,String model,String status,String action,String cost,Boolean positive,int inputTokens,int outputTokens) {
        static Result from(ModelMeter.Measured measured,Sample sample,Provider p) {
            var out=measured.outcome();
            var action=measured.result().advice().get(sample.field());
            var ok="OK".equals(out.status()) && action!=null;
            return new Result(p.slot(),p.model(),out.status(),ok?action.name():null,out.cost(),
                ok?action!=Advice.CONFIRM && action!=Advice.COMPARE_ORIGINAL:null,out.inputTokens(),out.outputTokens());
        }
    }
    record Item(Sample sample,Result baseline,Result candidate) {}
    record Stats(int tp,int tn,int fp,int fn,int failed,long inputTokens,long outputTokens,String cost,
                 Double accuracy,Double missRate,Double falseRate) {}
    record Run(long id,long version,String dataset,boolean upgrade,List<String> scenes,String state,String createdAt,
               String actor,String reason,String message,boolean acknowledged,String ackReason,Stats baseline,Stats candidate,
               List<Item> items,List<String> models,List<String> changes,int total,int completed) {}
    record Row(long id,long owner,String actor,String createdAt,String dataset,Plan plan,List<Result> results,
               String state,String message,String ackReason) {
        List<Item> items() {
            var all=new ArrayList<Item>();
            int i=0;
            for(var s:plan.samples) {
                all.add(new Item(s,i<results.size()?results.get(i):null,i+1<results.size()?results.get(i+1):null));
                i+=2;
            }
            return all;
        }
        Run render(boolean detail) {
            var all=items();
            var models=plan.pairs.stream().map(p->NAMES.get(p.scene)+" · "+describe(p.baseline)+" → "+describe(p.candidate)).toList();
            return new Run(id,plan.base.version(),dataset,plan.upgrade!=null,plan.pairs.stream().map(Pair::scene).toList(),
                state,createdAt,actor,plan.reason,message,ackReason!=null,ackReason,score(all,false),score(all,true),
                detail?all:List.of(),models,changes(plan),all.size()*2,results.size());
        }
    }
    private static String describe(Binding binding) {
        return binding.provider().name()+" / "+binding.provider().model();
    }
    private static String price(Long cents) {
        return cents==null?"不限额":BigDecimal.valueOf(cents,2).toPlainString()+" 元";
    }
    static List<String> changes(Plan plan) {
        if(plan.upgrade==null) return List.of();
        var a=plan.base.policy();
        var b=plan.upgrade;
        var diff=new ArrayList<String>();
        if(!Objects.equals(a.monthlyCents(),b.monthlyCents())) diff.add("月预算 "+price(a.monthlyCents())+" → "+price(b.monthlyCents()));
        for(var p:a.providers()) if(b.providers().stream().noneMatch(q->q.slot().equals(p.slot()))) diff.add("移除 "+p.name());
        for(var p:b.providers()) if(!a.providers().contains(p))
            diff.add("连接 "+p.slot()+" · "+p.name()+" / "+p.model()+(p.enabled()?" 启用":" 停用")
                +" · 每百万 Token 输入 "+price(p.inputPrice())+"，输出 "+price(p.outputPrice()));
        for(var r:b.routes()) if(!a.routes().contains(r))
            diff.add(NAMES.get(r.scene())+(r.enabled()?" 启用":" 停用")+" · "+b.bySlot(r.slot()).name());
        return List.copyOf(diff);
    }
    static Double percent(int n,int total) {
        return total==0?null:Math.round(10000.0*n/total)/100.0;
    }
    static Stats score(List<Item> items,boolean candidate) {
        int tp=0,tn=0,fp=0,fn=0,failed=0;
        long input=0,output=0;
        var cost=BigDecimal.ZERO;
        for(var item:items) {
            var result=candidate?item.candidate:item.baseline;
            if(result==null) continue;
            cost=cost.add(new BigDecimal(result.cost));
            input+=result.inputTokens;
            output+=result.outputTokens;
            if(result.positive==null) { failed++; continue; }
            if(item.sample.expected()) {
                if(result.positive) tp++; else fn++;
            } else if(result.positive) fp++; else tn++;
        }
        return new Stats(tp,tn,fp,fn,failed,input,output,cost.stripTrailingZeros().toPlainString(),
            percent(tp+tn,tp+tn+fp+fn),percent(fn,tp+fn),percent(fp,tn+fp));
    }

    // Never let strong performance on one scene hide regressions in another.
    static String alert(List<Item> items) {
        var warnings=new ArrayList<String>();
        for(var scene:ModelSettings.SCENES) {
            var group=items.stream().filter(i->scene.equals(i.sample.scene())).toList();
            if(group.isEmpty()) continue;
            var a=score(group,false);
            var b=score(group,true);
            var label=NAMES.get(scene);
            if(a.failed+b.failed!=0 || a.tp+a.tn+a.fp+a.fn!=group.size() || b.tp+b.tn+b.fp+b.fn!=group.size()
                || b.missRate==null || b.falseRate==null)
                throw new IllegalStateException("Incomplete quality comparison");
            if(b.fn>a.fn || b.fp>a.fp)
                warnings.add(label+"比基线多出"+(b.fn>a.fn?(b.fn-a.fn)+" 次漏报":"")+(b.fn>a.fn && b.fp>a.fp?"、":"")+(b.fp>a.fp?(b.fp-a.fp)+" 次误报":""));
            else if(b.accuracy<80 || b.missRate>20 || b.falseRate>20)
                warnings.add(label+"未达标");
        }
        return String.join("、",warnings);
    }
}
