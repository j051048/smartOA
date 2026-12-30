package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import cn.campus.office.platform.FlowRules.Required;
import cn.campus.office.platform.FlowRules.Rule;
import cn.campus.office.reimbursement.ApprovalRound;
import static cn.campus.office.platform.PilotTest.person;
import static cn.campus.office.reimbursement.ApprovalRound.Stage.*;
import static org.junit.jupiter.api.Assertions.*;

class FlowRulesTest {
    private static Rule rule(long id,String category,long min,Long max) {
        return new Rule(id,1,7,"合成规则",true,category,min,max,List.of(1,2,4),List.of());
    }
    @Test void chooseSpecificCategoryAndRespectUnitAndHalfOpenIntervals() {
        var low=rule(1,"*",0,null);
        var exact=rule(2,"travel",500,1000L);
        var high=rule(3,"travel",1000,null);
        var all=List.of(low,exact,high);
        assertEquals(exact,FlowRules.match(all,7,"travel",500));
        assertEquals(high,FlowRules.match(all,7,"travel",1000));
        assertEquals(low,FlowRules.match(all,7,"travel",499));
        assertEquals(low,FlowRules.match(all,7,"service",500));
        assertEquals(List.of(1,2,3,4),FlowRules.match(all,8,"travel",1000).stages());
        assertFalse(exact.overlaps(low));
        assertFalse(high.overlaps(exact));
        assertTrue(exact.overlaps(rule(9,"travel",999,null)));
    }

    private static Rule parse(List<Integer> stages,List<?> signers) {
        return Rule.parse(new Fields(Map.of("id",0,"version",0,"name","差旅","enabled",true,"category","travel",
            "unitId",7,"minCents",0,"maxCents",1000,"stages",stages,"coSigners",signers)));
    }
    @Test void rejectSkippedControlsDuplicatesAndUnreachableCoSigners() {
        for(var invalid:List.of(List.of(1,3),List.of(2),List.of(1,2,2),List.of(1,2,4,3),List.of(1,2,5)))
            assertThrows(OfficeError.class,()->parse(invalid,List.of()));
        var stages=List.of(1,2);
        var a=Map.of("stage",1,"userId",2);
        assertThrows(OfficeError.class,()->parse(stages,List.of(a,a)));
        assertThrows(OfficeError.class,()->parse(stages,List.of(Map.of("stage",3,"userId",5))));
        assertThrows(OfficeError.class,()->parse(stages,List.of(Map.of("stage",1,"userId",2,"role","finance"))));
        assertThrows(OfficeError.class,()->FlowRules.checkFixed(parse(stages,List.of(a)),Arrays.asList(null,2L,null,null)));
    }
    @Test void reserveCoSignersBeforeResolvingAutomaticAndIgnoreUnusedRoles() {
        var owner=person(1,7,"teacher","department_head");
        var staff=List.of(owner,person(2,7,"department_head","finance"),person(3,7,"department_head"),person(4,5,"finance"));
        var rule=parse(List.of(1,2),List.of(Map.of("stage",1,"userId",2)));
        var fixed=Arrays.asList(null,null,1L,2L);
        var plan=FlowRules.plan(owner,staff,fixed,rule,Required.ORIGINAL);
        assertEquals(List.of(3L,2L,4L),plan.steps().stream().map(FlowRules.Step::userId).toList());
        assertEquals(List.of("primary","co","primary"),plan.steps().stream().map(FlowRules.Step::kind).toList());
        assertThrows(OfficeError.class,()->FlowRules.plan(owner,staff.subList(0,3),fixed,rule,Required.ORIGINAL));
        assertThrows(OfficeError.class,()->FlowRules.plan(owner,staff,fixed,
            parse(List.of(1,2),List.of(Map.of("stage",1,"userId",1))),Required.ORIGINAL));
    }
    @Test void schoolRequirementKeepsMandatoryBaseAndChecksAllEnabledRules() {
        for(var invalid:List.of(List.of(1),List.of(1,3),List.of(1,2,3,3),List.of(1,2,4,3),List.of(1,2,5),List.of(1,2,"3")))
            assertThrows(OfficeError.class,()->FlowRules.parseStages(new Fields(Map.of("stages",invalid))));
        var original=rule(1,"*",0,null);
        var disabled=new Rule(5,1,8,"停用",false,"*",0,null,List.of(1,2),List.of());
        var chosen=new Required(3,List.of(1,2,3));
        chosen.checkEnabled(List.of(disabled));
        var e=assertThrows(OfficeError.class,()->chosen.checkEnabled(List.of(original,rule(2,"service",0,null),disabled)));
        assertEquals(409,e.status);
        assertTrue(e.getMessage().contains("#1") && e.getMessage().contains("#2") && !e.getMessage().contains("#5"));
        new Required(4,List.of(1,2,4)).checkEnabled(List.of(original,disabled));
    }
    @Test void aCoSignerOrAnOwnerWithTheRoleCannotReplaceAMandatoryPrincipal() {
        var owner=person(1,7,"teacher","school_leader");
        var staff=List.of(owner,person(2,7,"department_head"),person(3,7,"finance"),person(4,7,"finance","school_leader"));
        var required=new Required(1,List.of(1,2,4));
        var co=List.of(Map.of("stage",2,"userId",4));
        var fixed=Collections.<Long>nCopies(4,null);
        var shortRoute=parse(List.of(1,2),co);
        assertEquals(3,FlowRules.plan(owner,staff,fixed,shortRoute,Required.ORIGINAL).steps().size());
        assertThrows(OfficeError.class,()->FlowRules.plan(owner,staff,fixed,shortRoute,required));
        assertThrows(OfficeError.class,()->FlowRules.plan(owner,staff,fixed,parse(List.of(1,2,4),co),required));
        assertEquals(required,FlowRules.plan(owner,staff,fixed,parse(List.of(1,2,4),List.of()),required).required());
    }
    @Test void schoolRequiresFourDistinctPrimarySignersEvenWithALegacyMinimum() {
        var owner=person(1,7,"teacher","school_leader");
        var staff=List.of(owner,person(2,7,"department_head"),person(3,7,"finance"),
            person(4,7,"supervising_leader","school_leader"),person(5,7,"school_leader"));
        var fixed=Collections.<Long>nCopies(4,null);
        for(var shortPath:List.of(List.of(1,2),List.of(1,2,3),List.of(1,2,4))) {
            var stored=new Required(3,shortPath);
            var rule=parse(shortPath,List.of());
            assertSame(stored,stored.effective(false));
            assertEquals(shortPath,FlowRules.plan(owner,staff,fixed,rule,stored.effective(false)).required().stages());
            var school=stored.effective(true);
            assertEquals(List.of(1,2,3,4),school.stages());
            assertEquals(409,assertThrows(OfficeError.class,()->FlowRules.plan(owner,staff,fixed,rule,school)).status);
        }
        var school=Required.ORIGINAL.effective(true);
        var full=parse(List.of(1,2,3,4),List.of());
        assertThrows(OfficeError.class,()->FlowRules.plan(owner,staff.subList(0,4),fixed,full,school));
        var plan=FlowRules.plan(owner,staff,fixed,full,school);
        assertEquals(List.of(2L,3L,4L,5L),plan.steps().stream().map(FlowRules.Step::userId).toList());
        assertSame(school,school.effective(true));
    }
    @Test void schoolBlocksShortInFlightVotesAndHonorsFullHistoricalRoutes() {
        var head=new ClaimAccess.FlowStep(1,"部门代理人","primary","approved","");
        var finance=new ClaimAccess.FlowStep(2,"财务接收人","primary","approved","");
        var extra=new ClaimAccess.FlowStep(2,"兼任分管领导","added","approved","加签");
        var principal=new ClaimAccess.FlowStep(4,"校领导","primary","pending","");
        var missing=List.of(head,finance,extra,principal);
        var legacy=new ClaimFlow.Frozen(List.of(1,2,4),List.of(),Required.ORIGINAL);
        assertEquals(legacy.stages(),legacy.verify(4,missing,false));
        assertEquals(409,assertThrows(OfficeError.class,()->legacy.verify(4,missing,true)).status);
        var full=new ClaimFlow.Frozen(List.of(1,2,3,4),List.of(),Required.ORIGINAL);
        assertThrows(OfficeError.class,()->full.verify(4,missing,true));
        var supervisor=new ClaimAccess.FlowStep(3,"分管领导","primary","approved","");
        assertEquals(full.stages(),full.verify(4,List.of(head,finance,extra,supervisor,principal),true));
        assertEquals(List.of(1,2),full.required().stages());
    }
    @Test void frozenVersionCannotBeReplacedByTheCurrentPolicyOrAnAddedSigner() {
        var mapper=new tools.jackson.databind.ObjectMapper();
        var old=Required.read(mapper,0,null);
        var strict=Required.read(mapper,1,"[1,2,4]");
        assertThrows(OfficeError.class,()->Required.read(mapper,1,null));
        assertThrows(OfficeError.class,()->Required.read(mapper,2,"[1,4]"));
        var voted=new ClaimAccess.FlowStep(1,"部门代理人","primary","approved","");
        var pending=new ClaimAccess.FlowStep(2,"财务接收人","primary","pending","");
        var extra=new ClaimAccess.FlowStep(2,"兼任校领导","added","pending","加签");
        var shortPath=List.of(voted,pending,extra);
        assertEquals(List.of(1,2),new ClaimFlow.Frozen(List.of(1,2),List.of(),old).verify(2,shortPath));
        assertThrows(OfficeError.class,()->new ClaimFlow.Frozen(List.of(1,2),List.of(),strict).verify(2,shortPath));
        var pinned=new ClaimFlow.Frozen(List.of(1,2,4),List.of(),strict);
        assertThrows(OfficeError.class,()->pinned.verify(2,shortPath));
        var last=new ClaimAccess.FlowStep(4,"校领导","primary","waiting","");
        assertEquals(List.of(1,2,4),pinned.verify(2,List.of(voted,pending,last)));
        assertThrows(OfficeError.class,()->pinned.verify(4,List.of(voted,pending,last)));
    }
    @Test void onlyAdvanceAlongRemainingApprovedPath() {
        var finance=new ApprovalRound(FINANCE);
        assertEquals(APPROVED,finance.advance(List.of(1,2)).stage());
        assertEquals(PRINCIPAL,finance.advance(List.of(1,2,4)).stage());
        assertEquals(SUPERVISOR,finance.advance(List.of(1,2,3)).stage());
        assertThrows(IllegalStateException.class,()->finance.advance(List.of(1,4)));
        assertThrows(IllegalStateException.class,()->finance.advance(List.of(1,2,2)));
    }
}
