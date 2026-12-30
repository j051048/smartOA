package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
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
        var plan=FlowRules.plan(owner,staff,fixed,rule);
        assertEquals(List.of(3L,2L,4L),plan.steps().stream().map(FlowRules.Step::userId).toList());
        assertEquals(List.of("primary","co","primary"),plan.steps().stream().map(FlowRules.Step::kind).toList());
        assertThrows(OfficeError.class,()->FlowRules.plan(owner,staff.subList(0,3),fixed,rule));
        assertThrows(OfficeError.class,()->FlowRules.plan(owner,staff,fixed,
            parse(List.of(1,2),List.of(Map.of("stage",1,"userId",1)))));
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
