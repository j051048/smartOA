package cn.campus.office.platform;

import java.util.*;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.SchoolOnboarding.Band;
import cn.campus.office.platform.FlowRules.*;

/** Read-only rehearsal. Intersect inclusive material bands with half-open routing rules.
 * Each resulting interval has a constant winner, so one resolution covers every cent. */
final class ApprovalCoverage {
    static final List<Integer> FOUR=FlowRules.FOUR_STAGES;
    record Assignment(long unitId,int stage,long principal) {}
    record Span(String category,long fromCents,long toCents,boolean confirmed,long ruleId,String ruleName) {}
    record Path(long ruleId,List<Integer> stages,List<String> original,List<String> current,String problem) {}
    record Group(Path path,List<Long> owners) {}
    record Warning(String area,String message,List<Long> owners) {}
    record Check(List<Span> spans,List<Group> groups,List<Warning> warnings,int passed,int total,
                 int eligible,boolean complete,List<String> budgets,List<String> conflicts) {}
    record Hall(String name,List<Long> receivers) {}
    private record Issue(String area,String message) {}
    private final List<Account> staff,financeStaff;
    private final Map<Assignment,Long> proxies;
    private final Map<Long,String> labels;
    private final Required required;
    private final List<Rule> rules;
    private final List<Band> bands;
    private final List<Hall> halls;
    private final boolean travel,travelPublished;

    ApprovalCoverage(List<Account> staff,Map<Assignment,Long> proxies,List<Rule> rules,Required required,
                     List<Band> bands,List<Hall> halls,boolean travel,boolean travelPublished) {
        this.staff=staff;
        this.financeStaff=staff.stream().filter(a->a.has("finance") && PurchaseBook.member(a)).toList();
        this.proxies=proxies;
        this.rules=rules;
        this.required=required;
        this.bands=bands;
        this.halls=halls;
        this.travel=travel;
        this.travelPublished=travelPublished;
        this.labels=new HashMap<>();
        staff.forEach(a->labels.put(a.id(),SchoolOnboarding.label(a)));
    }

    static List<Span> partition(long unit,List<Band> bands,List<Rule> rules) {
        var spans=new ArrayList<Span>();
        for(var band:bands) {
            long start=band.fromCents(),end=band.toCents()+1;
            var cuts=new TreeSet<Long>();
            cuts.add(start);cuts.add(end);
            for(var r:rules) {
                if(!r.enabled() || r.unitId()!=unit || !("*".equals(r.category()) || band.category().equals(r.category())))continue;
                if(r.minCents()>start && r.minCents()<end)cuts.add(r.minCents());
                if(r.maxCents()!=null && r.maxCents()>start && r.maxCents()<end)cuts.add(r.maxCents());
            }
            for(long until:cuts.tailSet(start,false)) {
                var rule=FlowRules.match(rules,unit,band.category(),start);
                spans.add(new Span(band.category(),start,until-1,band.confirmed(),rule.id(),rule.name()));
                start=until;
            }
        }
        return List.copyOf(spans);
    }

    private record Simulation(Path path,boolean cashierConflict) {}
    private Simulation check(Account owner,List<Long> fixed,Rule rule,Long autoCashier) {
        try {
            var steps=FlowRules.plan(owner,staff,fixed,rule,required).steps();
            boolean cashierConflict=Objects.equals(autoCashier,owner.id());
            var original=new ArrayList<String>();
            var current=new ArrayList<String>();
            var excluded=new HashSet<Long>();
            excluded.add(owner.id());
            steps.forEach(s->excluded.add(s.userId()));
            var effective=new HashSet<Long>();
            for(var s:steps) {
                var agent=proxies.get(new Assignment(owner.unitId(),s.stage(),s.userId()));
                boolean delegated=agent!=null && !excluded.contains(agent) && labels.containsKey(agent);
                long who=delegated?agent:s.userId();
                if(!effective.add(who))throw OfficeError.conflict("代理后审批人重复，请检查临时代理");
                if(autoCashier!=null && (s.stage()==2 || s.stage()==4) &&
                    (who==autoCashier || s.userId()==autoCashier))cashierConflict=true;
                String tag=s.stage()+"审"+(s.kind().equals("co")?"会签":"")+" ";
                original.add(tag+labels.get(s.userId()));
                current.add(tag+labels.get(who)+(delegated?" · 代理":""));
            }
            return new Simulation(new Path(rule.id(),rule.stages(),original,current,""),cashierConflict);
        }catch(OfficeError e){
            if(e.status!=409)throw e;
            return new Simulation(new Path(rule.id(),rule.stages(),List.of(),List.of(),e.getMessage()),false);
        }
    }

    // Settlement is separate from claim routing. Do not turn a missing cashier into a false
    // negative for a core school's first trial claim, or hide its effect on actual payments.
    private void settlement(Account owner,List<Long> fixed,Map<Issue,List<Long>> issues) {
        var finance=financeStaff.stream().filter(a->a.id()!=owner.id()).toList();
        Long principal=fixed.get(3);
        boolean canPay=finance.size()>=2 && staff.stream().anyMatch(a->a.id()!=owner.id() &&
            (principal==null || principal==a.id()) && Routing.qualified(a,4,owner.unitId()) &&
            (finance.size()>2 || !finance.contains(a)));
        if(!canPay)flag(issues,"付款",finance.size()<2?"排除申请人后，制单财务和独立出纳不足两人":
            "无可独立审批付款的校领导，请核对指定人员与岗位回避",owner);
        if(travel) {
            if(!travelPublished)flag(issues,"差旅","请财务发布出差标准后再发起差旅申请",owner);
            try {
                var reserved=new HashSet<Long>();
                var selected=Routing.assign(owner,staff,fixed,List.of(1,2,4),Set.of());
                for(var a:selected)reserved.add(a.id());
                int index=0;
                for(int stage:List.of(1,2,4)) {
                    var agent=proxies.get(new Assignment(owner.unitId(),stage,selected.get(index++).id()));
                    if(agent!=null)reserved.add(agent);
                }
                if(finance.stream().noneMatch(a->!reserved.contains(a.id())))
                    flag(issues,"差旅","无独立出纳，请核对审批人、代理与财务人员",owner);
            } catch(OfficeError e) {
                if(e.status!=409)throw e;
                flag(issues,"差旅",e.getMessage(),owner);
            }
        }
        for(var hall:halls) if(hall.receivers().stream().noneMatch(a->a!=owner.id()))
            flag(issues,"食堂采购",hall.name()+" 缺少申请人以外的在岗验收负责人",owner);
    }
    private static void flag(Map<Issue,List<Long>> issues,String area,String message,Account owner) {
        issues.computeIfAbsent(new Issue(area,message),k->new ArrayList<>()).add(owner.id());
    }

    Check assess(long unit,List<Account> owners,List<Long> fixed,long ceiling) {
        return assess(unit,owners,fixed,ceiling,null);
    }
    Check assess(long unit,List<Account> owners,List<Long> fixed,long ceiling,Long autoCashier) {
        var active=rules.stream().filter(r->r.enabled() && r.unitId()==unit).toList();
        var spans=partition(unit,bands,active);
        var winners=new LinkedHashMap<Long,Rule>();
        for(var s:spans)winners.computeIfAbsent(s.ruleId(),k->FlowRules.match(active,unit,s.category(),s.fromCents()));
        var grouped=new LinkedHashMap<Path,List<Long>>();
        var issues=new LinkedHashMap<Issue,List<Long>>();
        int passed=0,eligible=0;
        for(var owner:owners) {
            var valid=new HashSet<Long>();
            boolean cashierConflict=false;
            for(var rule:winners.values()) {
                var simulation=check(owner,fixed,rule,autoCashier);
                Path path=simulation.path();
                cashierConflict|=simulation.cashierConflict();
                grouped.computeIfAbsent(path,k->new ArrayList<>()).add(owner.id());
                if(path.problem().isEmpty())valid.add(rule.id());
            }
            boolean trial=false;
            for(var s:spans) {
                if(!valid.contains(s.ruleId()))continue;
                passed++;
                if(s.confirmed() && s.fromCents()<=ceiling)trial=true;
            }
            if(trial)eligible++;
            settlement(owner,fixed,issues);
            if(cashierConflict)flag(issues,"简易派单","默认出纳与部分路线的申请人、财务或校领导签署人重合，请核对当前代理及到期后路线",owner);
        }
        int total=spans.size()*owners.size();
        var conflicts=active.stream().filter(r->!r.stages().equals(FOUR)).map(Rule::name).toList();
        boolean complete=total>0 && passed==total && required.stages().equals(FOUR) &&
            conflicts.isEmpty() && spans.stream().allMatch(Span::confirmed);
        var warnings=issues.entrySet().stream().map(e->new Warning(
            e.getKey().area(),e.getKey().message(),e.getValue())).toList();
        var paths=grouped.entrySet().stream().map(e->new Group(e.getKey(),e.getValue())).toList();
        // Do not expose ledger balances to the school configuration role.
        var funded=spans.stream().map(s->ceiling<s.fromCents()?"none":ceiling<s.toCents()?"partial":"full").toList();
        return new Check(spans,paths,warnings,passed,total,eligible,complete,funded,conflicts);
    }
}
