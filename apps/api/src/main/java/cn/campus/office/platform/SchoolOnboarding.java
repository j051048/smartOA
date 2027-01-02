package cn.campus.office.platform;

import java.util.*;
import cn.campus.office.platform.ApprovalCoverage.Assignment;
import static cn.campus.office.reimbursement.MaterialPolicy.MAX_CENTS;
import java.util.stream.Collectors;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;

/** A consistent, read-only rehearsal. Never grant a role, consume budget or create a test claim here. */
@RestController
@Profile("local")
class SchoolOnboarding {
    private final OfficeStore store;
    private final ApprovalRouting routing;
    private final MaterialCatalog materials;
    private final BudgetService budgets;
    private final RiskPolicies risks;
    private final FlowRules flows;
    private final WxGateway wechat;
    private final ModelSettings models;

    SchoolOnboarding(OfficeStore store,ApprovalRouting routing,MaterialCatalog materials,BudgetService budgets,
                     RiskPolicies risks,FlowRules flows,WxGateway wechat,ModelSettings models) {
        this.flows=flows; this.wechat=wechat; this.models=models;
        this.store=store; this.routing=routing; this.materials=materials; this.budgets=budgets; this.risks=risks;
    }

    record Band(String category,long fromCents,long toCents,boolean confirmed) {}
    record Applicant(long id,String name,String username,boolean head,List<String> path,List<String> current,String problem) {}
    record Unit(long id,String name,int staff,int teachers,int routed,int projects,int fundedProjects,
                boolean ready,List<Applicant> applicants,ApprovalCoverage.Check coverage) {}
    record Report(String school,int year,boolean formal,int policyVersion,int confirmed,int bands,List<Band> ranges,
                  int riskVersion,boolean budgetEnabled,boolean budgetRequired,boolean budgetPublished,
                  boolean foodEnabled,long halls,List<Unit> units,List<Integer> requiredStages,Preflight preflight) {}
    record Preflight(SchoolModules.Settings modules,int financeStaff,String paymentMode,String defaultCashier,
                     boolean travelPublished,Map<String,Integer> hallsMissing,boolean wechat,boolean todoTemplate,
                     boolean progressTemplate,String ai,int aiScenes) {}

    // Counts only. The school administrator does not need billing, balances, template IDs or keys.
    static Preflight preflight(SchoolModules.Settings modules,List<Account> staff,PaymentPolicyApi.Policy policy,
                               boolean travel,Collection<Set<String>> halls,WxGateway.Config wx,ModelSettings.Readiness ai) {
        var finance=staff.stream().filter(a->Routing.qualified(a,2,0)).toList();
        String cashier=policy.cashierId()==null?"unset":
            finance.stream().anyMatch(a->a.id()==policy.cashierId())?"active":"invalid";
        Map<String,Integer> gaps=new LinkedHashMap<>();
        for(var duty:List.of("inspect","fix","review","lead"))
            gaps.put(duty,(int)halls.stream().filter(h->!h.contains(duty)).count());
        var kinds=wx.templates().stream().map(WxGateway.Template::kind).toList();
        return new Preflight(modules,finance.size(),policy.mode(),cashier,travel,gaps,wx.enabled(),
            kinds.contains("todo"),kinds.contains("progress"),ai.state(),ai.scenes());
    }

    @GetMapping("/api/v1/admin/onboarding")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Report inspect(@AuthenticationPrincipal Ticket ticket) {
        return inspect(ticket,true);
    }

    record Summary(String checkedAt,String school,int staff,int teachers,int units,int teachingUnits,
                   int readyUnits,int affected,long firstUnit,String firstName,String issue,boolean standard,
                   int year,boolean budgetOn,boolean budgetPublished,boolean formal,int confirmed,int bands) {}

    @GetMapping("/api/v1/admin/console")
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Summary summary(@AuthenticationPrincipal Ticket ticket) {
        return summarize(inspect(ticket,false));
    }

    // Only a compact count and one actionable department cross the wire. An owner who has
    // overlapping problems in different categories must only be counted once.
    static Summary summarize(Report r) {
        int staff=0,teachers=0,teaching=0,ready=0;
        long first=0;
        String name="",issue="";
        var affected=new HashSet<Long>();
        boolean standard=r.requiredStages.equals(ApprovalCoverage.FOUR);
        for(var u:r.units) {
            staff+=u.staff;
            teachers+=u.teachers;
            if(u.teachers==0)continue;
            teaching++;
            if(u.ready)ready++;
            if(!u.coverage.conflicts().isEmpty())standard=false;
            for(var group:u.coverage.groups()) {
                if(group.path().problem().isEmpty())continue;
                affected.addAll(group.owners());
                if(first!=0)continue;
                first=u.id; name=u.name; issue=group.path().problem();
            }
        }
        return new Summary(java.time.Instant.now().toString(),r.school,staff,teachers,r.units.size(),
            teaching,ready,affected.size(),first,name,issue,standard,r.year,r.budgetEnabled||r.budgetRequired,
            r.budgetPublished,r.formal,r.confirmed,r.bands);
    }

    private Report inspect(Ticket ticket,boolean detailed) {
        if(ticket==null || !ticket.user().enabled() || !ticket.user().has("super_admin"))throw OfficeError.forbidden();
        String school=store.db.queryForObject("SELECT name FROM campus_school WHERE id=1",String.class);
        var config=SchoolModules.current(store);
        var policy=materials.current().policy();
        var bands=policy.rules().stream().map(r->new Band(r.category(),r.fromCents(),r.toCents(),
            policy.formal() && r.confirmed())).toList();
        int confirmed=(int)bands.stream().filter(Band::confirmed).count();
        long minimum=bands.stream().filter(Band::confirmed).mapToLong(Band::fromCents).min().orElse(1);
        var plan=budgets.overview(Budgets.currentYear(),null);
        var funding=plan.units().stream().collect(Collectors.toMap(Budgets.Unit::unitId,u->u));
        var staff=store.accounts(null).stream().filter(Account::enabled).toList();
        var people=staff.stream().collect(Collectors.groupingBy(Account::unitId));
        var approvers=staff.stream().filter(a->!Collections.disjoint(a.roles(),OfficeStore.STEPS)).toList();
        var names=approvers.stream().collect(Collectors.toMap(Account::id,SchoolOnboarding::label));
        var routes=routing.routes().stream().collect(Collectors.toMap(ApprovalRouting.Route::unitId,r->r));
        var proxies=new HashMap<Assignment,Long>();
        store.db.query("SELECT unit_id,stage,user_id,agent_id FROM campus_flow_active WHERE school_id=1",
            r->{proxies.put(new Assignment(r.getLong(1),r.getInt(2),r.getLong(3)),r.getLong(4));});
        var required=flows.required();
        var halls=new LinkedHashMap<Long,ApprovalCoverage.Hall>();
        var duties=new HashMap<Long,Set<String>>();
        boolean foodPurchase=config.purchases() && config.food();
        if(detailed || foodPurchase)store.db.query("""
            SELECT h.id,h.name,f.user_id,f.duty FROM campus_food_hall h LEFT JOIN campus_food_effective f
              ON h.school_id=f.school_id AND h.id=f.hall_id
            WHERE h.school_id=1 ORDER BY h.id
            """,r->{
                long id=r.getLong(1);
                var assigned=duties.computeIfAbsent(id,k->new HashSet<>());
                if(r.getObject(3)!=null)assigned.add(r.getString(4));
                if(foodPurchase) {
                    if(!halls.containsKey(id))halls.put(id,new ApprovalCoverage.Hall(r.getString(2),new ArrayList<>()));
                    if("fix".equals(r.getString(4)))halls.get(id).receivers().add(r.getLong(3));
                }
            });
        boolean travelPublished=store.count("SELECT COUNT(*) FROM campus_travel_policy WHERE school_id=1")>0;
        var payment=detailed?PaymentPolicyApi.current(store):null;
        Long autoCashier=config.budgets() && payment!=null && "simple".equals(payment.mode())?payment.cashierId():null;
        var check=new ApprovalCoverage(approvers,proxies,flows.all(),required,bands,List.copyOf(halls.values()),config.budgets(),
            travelPublished);
        var units=new ArrayList<Unit>();
        for(var d:plan.directory()) {
            var group=people.getOrDefault(d.unitId(),List.of());
            var route=routes.get(d.unitId());
            var owners=group.stream().filter(u->u.has("teacher") && !u.repairWorker()
                    && !u.has("administrator") && !u.has("super_admin")).toList();
            var applicants=detailed?owners.stream().map(u->simulate(u,approvers,route.approvers(),proxies,names)).toList():List.<Applicant>of();
            int routed=(int)applicants.stream().filter(a->a.problem().isEmpty()).count();
            var fund=funding.get(d.unitId());
            int projects=fund==null ? 0 : fund.projects().size();
            int usable=fund==null || plan.balance().availableCents()<minimum || fund.balance().availableCents()<minimum
                ? 0 : (int)fund.projects().stream().filter(p->p.balance().availableCents()>=minimum).count();
            long ceiling=MAX_CENTS;
            if(config.budgets() || plan.required())ceiling=fund==null?0:
                Math.min(Math.min(plan.balance().availableCents(),fund.balance().availableCents()),
                    fund.projects().stream().mapToLong(p->p.balance().availableCents()).max().orElse(0));
            var coverage=check.assess(d.unitId(),owners,route.approvers(),ceiling,autoCashier);
            units.add(new Unit(d.unitId(),d.unitName(),group.size(),owners.size(),routed,projects,usable,coverage.eligible()>0,applicants,coverage));
        }
        return new Report(school,plan.year(),policy.formal(),policy.version(),confirmed,bands.size(),bands,
            risks.current().version(),config.budgets(),plan.required(),plan.version()>0,config.food(),
            duties.size(),units,required.stages(),detailed?preflight(config,approvers,payment,travelPublished,
                duties.values(),wechat.config(),models.readiness()):null);
    }

    static String label(Account a) { return a.name()+"（"+a.username()+"）"; }

    // Principal order is the fallback after all active delegations expire. New submissions have no handovers.
    private static Applicant simulate(Account owner,List<Account> staff,List<Long> chosen,
                                      Map<Assignment,Long> proxies,Map<Long,String> names) {
        boolean head=owner.has("department_head");
        try {
            var selected=Routing.assign(owner,staff,chosen);
            var path=selected.stream().map(SchoolOnboarding::label).toList();
            var current=new ArrayList<>(path);
            for(int i=0;i<selected.size();i++) {
                Long proxy=proxies.get(new Assignment(owner.unitId(),i+1,selected.get(i).id()));
                if(proxy!=null && proxy!=owner.id() && names.containsKey(proxy) &&
                    selected.stream().noneMatch(a->a.id()==proxy)) current.set(i,names.get(proxy)+" · 代理");
            }
            return new Applicant(owner.id(),owner.name(),owner.username(),head,path,current,"");
        } catch(OfficeError e) {
            if(e.status!=409) throw e;
            return new Applicant(owner.id(),owner.name(),owner.username(),head,List.of(),List.of(),e.getMessage());
        }
    }
}
