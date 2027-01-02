package cn.campus.office.platform;

import cn.campus.office.platform.FlowRules.*;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.SchoolOnboarding.Band;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.ApprovalCoverage.*;

class ApprovalCoverageTest {
    private static Account person(long id,String... roles) {
        return new Account(id,"a"+id,"姓名"+id,1,"教务处",List.of(roles),true);
    }
    private static final List<Account> owners=List.of(person(1,"teacher"),person(2,"teacher","finance"));
    private static final List<Account> staff=List.of(owners.getFirst(),owners.getLast(),
        person(3,"department_head"),person(4,"finance"),person(5,"supervising_leader"),
        person(6,"school_leader"),person(7,"finance"));
    private static final List<Long> fixed=List.of(3L,4L,5L,6L);
    private static final List<Band> bands=List.of(new Band("procurement",1,99,true),
        new Band("procurement",100,99999999999L,true));
    private static final Rule specific=new Rule(10,1,1,"精确",true,"procurement",99,101L,FOUR,List.of(new Co(2,2)));
    private static final Rule fallback=new Rule(20,1,1,"兜底",true,"*",50,100L,FOUR,List.of());

    private Check run(List<Rule> rules,List<Band> policy,long limit) {
        return new ApprovalCoverage(staff,Map.of(new Assignment(1,2,4),7L),rules,new Required(1,FOUR),
            policy,List.of(new Hall("一食堂",List.of(1L))),true,false).assess(1,owners,fixed,limit);
    }

    @Test void everyCentOfBothInclusiveBandsHasTheRuntimeWinner() {
        var rules=List.of(fallback,specific);
        var c=run(rules,bands,99);
        assertEquals(List.of(1L,50L,99L,100L,101L),c.spans().stream().map(Span::fromCents).toList());
        assertEquals(List.of(49L,98L,99L,100L,99999999999L),c.spans().stream().map(Span::toCents).toList());
        for(var s:c.spans())for(long n:List.of(s.fromCents(),s.toCents()))
            assertEquals(FlowRules.match(rules,1,s.category(),n).id(),s.ruleId());
        assertEquals(List.of("full","full","full","none","none"),c.budgets());
        assertEquals(10,c.total());
        assertEquals(8,c.passed());
        assertEquals(2,c.eligible());
        assertFalse(c.complete());
        var failed=c.groups().stream().filter(g->!g.path().problem().isBlank()).toList();
        assertEquals(1,failed.size());
        assertEquals(List.of(2L),failed.getFirst().owners());
        assertEquals(10,failed.getFirst().path().ruleId());
        assertTrue(c.groups().stream().anyMatch(g->g.path().current().size()==5
            && g.path().current().get(1).contains("代理") && !g.path().original().get(1).contains("代理")));
    }

    @Test void trialRequiresValidPersonPolicyAndBudgetInTheSameSpan() {
        var pending=List.of(new Band("procurement",1,98,false),new Band("procurement",99,999,true));
        assertEquals(0,run(List.of(specific),pending,98).eligible());
        assertEquals(1,run(List.of(specific),pending,99).eligible());
        assertEquals(2,run(List.of(specific),pending,101).eligible());
        assertFalse(run(List.of(),pending,101).complete());
        var c=run(List.of(),bands,0);
        assertEquals(0,c.eligible());
        assertTrue(c.complete());
        assertEquals(4,c.passed());
        assertTrue(c.warnings().stream().anyMatch(w->w.area().equals("食堂采购")&&w.owners().equals(List.of(1L))));
        assertTrue(c.warnings().stream().anyMatch(w->w.message().contains("出差标准")));
    }

    @Test void maskedShortRuleBlocksReadinessEvenIfPreciseRuleWins() {
        var shortRule=new Rule(30,1,1,"历史短链",true,"*",99,101L,List.of(1,2),List.of());
        var full=new Rule(40,1,1,"精确",true,"procurement",99,101L,FOUR,List.of());
        var c=run(List.of(shortRule,full),bands,1);
        assertEquals(c.total(),c.passed());
        assertEquals(List.of("历史短链"),c.conflicts());
        assertFalse(c.complete());
        assertTrue(run(List.of(full),bands,1).complete());
    }

    @Test void simpleDispatchWarnsOnOwnerSignerOrActiveProxyButOrdinaryTrialStaysEligible() {
        var coverage=new ApprovalCoverage(staff,Map.of(new Assignment(1,2,4),7L),List.of(),
            new Required(1,FOUR),bands,List.of(),true,true);
        for(long id:List.of(4L,7L,2L)) {
            var c=coverage.assess(1,owners,fixed,1,id);
            assertTrue(c.complete());
            assertEquals(2,c.eligible());
            assertEquals(id==2?List.of(2L):List.of(1L,2L),c.warnings().stream()
                .filter(w->w.area().equals("简易派单")).findFirst().orElseThrow().owners());
        }
        assertTrue(coverage.assess(1,owners,fixed,1,null).warnings().stream()
            .noneMatch(w->w.area().equals("简易派单")));
    }
    @Test void makerAndCashierMustBeDifferentAndCannotBeTheApplicant() {
        var two=staff.stream().filter(a->a.id()!=7).toList();
        var c=new ApprovalCoverage(two,Map.of(),List.of(),new Required(1,FOUR),bands,List.of(),true,true)
            .assess(1,owners,fixed,1);
        var warn=c.warnings().stream().filter(w->w.area().equals("付款")).toList();
        assertEquals(1,warn.size());
        assertEquals(List.of(2L),warn.getFirst().owners());
        assertEquals(2,c.eligible());
    }
    @Test void preflightCountsEffectiveAppointmentsAndNeverExposesRosterOrTemplateIdentifiers() {
        var modules=new SchoolModules.Settings(9,true,false,true,true);
        var off=new Account(99L,"off","停用财务",1,"校办",List.of("finance"),false);
        var staffWithDisabled=new ArrayList<>(staff);
        staffWithDisabled.add(off);
        var config=new WxGateway.Config(true,List.of(new WxGateway.Template("todo","not-for-onboarding")));
        var ai=new ModelSettings.Readiness("company",2);
        var r=SchoolOnboarding.preflight(modules,staffWithDisabled,new PaymentPolicyApi.Policy("simple",99L,1),
            false,List.of(Set.of("fix","inspect","review","lead"),Set.of("inspect"),Set.of()),config,ai);
        assertEquals(3,r.financeStaff());
        assertEquals("invalid",r.defaultCashier());
        assertEquals(Map.of("inspect",1,"fix",2,"review",2,"lead",2),r.hallsMissing());
        assertTrue(r.todoTemplate());
        assertFalse(r.progressTemplate());
        assertFalse(r.travelPublished());
        assertEquals(9,r.modules().version());
        assertEquals(2,r.aiScenes());
        assertFalse(r.toString().contains("not-for-onboarding"));
        assertFalse(r.toString().contains("姓名"));
        assertEquals("unset",SchoolOnboarding.preflight(modules,staff,new PaymentPolicyApi.Policy("strict",null,0),
            true,List.of(),config,ai).defaultCashier());
        assertEquals("active",SchoolOnboarding.preflight(modules,staff,new PaymentPolicyApi.Policy("simple",7L,1),
            true,List.of(),config,ai).defaultCashier());
    }
}
