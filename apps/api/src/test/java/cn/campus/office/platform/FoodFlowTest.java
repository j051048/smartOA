package cn.campus.office.platform;

import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class FoodFlowTest {
    private static final Instant NOW=Instant.parse("2026-12-29T04:00:00Z");

    @Test void eligibilityIsIndependentFromDuty() {
        for(String role:OfficeStore.ROLES) {
            var user=new OfficeStore.Account(1,"sample","甲",1,"校办",List.of(role),true);
            assertEquals(!Set.of("vendor","repairer","super_admin").contains(role),FoodFlow.member(user));
        }
        assertFalse(FoodFlow.member(new OfficeStore.Account(1,"sample","甲",1,"校办",List.of("teacher"),false)));
    }
    @Test void independentReviewEvenAfterRoleChanges() {
        var item=new FoodFlow(1,2,3,"verify",NOW,false);
        for(long person=1;person<=3;person++) {
            assertFalse(item.responsible(person,"review"));
            assertTrue(item.actions(person,"review",NOW).isEmpty());
        }
        assertEquals(List.of("reject","pass"),item.actions(4,"review",NOW));
        assertTrue(item.full(4,"review"));
        assertFalse(item.full(5,"lead"));
        assertFalse(item.visible(6,"fix"));
    }
    @Test void onlyCurrentWorkerAndOneManualReminderPerStage() {
        var item=new FoodFlow(1,2,3,"rectify",NOW,false);
        assertEquals(List.of("fix"),item.actions(3,"fix",NOW));
        assertFalse(item.visible(4,"fix"));
        assertTrue(item.actions(5,"lead",NOW.minusMillis(1)).isEmpty());
        assertEquals(List.of("remind"),item.actions(5,"lead",NOW));
        assertTrue(new FoodFlow(1,2,3,"rectify",NOW,true).actions(5,"lead",NOW).isEmpty());
        assertFalse(new FoodFlow(1,2,3,"done",null,false).overdue(NOW));
    }
    @Test void selfChecksAndFeedbackFollowDifferentPaths() {
        var body=new HashMap<String,Object>(Map.of("requestId","req-100000000","hallId",1,"kind","inspection",
            "description","核对现场记录","category","消毒记录","attachmentIds",List.of()));
        assertThrows(OfficeError.class,()->FoodFlow.Create.parse(body));
        body.put("abnormal",false);
        assertEquals("recorded",FoodFlow.Create.parse(body).initial());
        body.put("abnormal",true);
        assertEquals("rectify",FoodFlow.Create.parse(body).initial());
        body.put("kind","feedback");
        assertThrows(OfficeError.class,()->FoodFlow.Create.parse(body));
        body.remove("abnormal");
        assertThrows(OfficeError.class,()->FoodFlow.Create.parse(body));
        body.put("category","就餐环境");
        assertEquals("triage",FoodFlow.Create.parse(body).initial());
    }
    @Test void requireEvidenceAndRestrictAssignmentAndReviewInput() {
        var body=new HashMap<String,Object>(Map.of("action","fix","version",1,"note","处理说明"));
        for(var files:List.of(List.of(),List.of(1,1),List.of(1,2,3,4,5))) {
            body.put("attachmentIds",files);
            assertThrows(OfficeError.class,()->FoodFlow.Action.parse(body));
        }
        body.put("attachmentIds",List.of(1));
        assertEquals(List.of(1L),FoodFlow.Action.parse(body).files());
        body.remove("attachmentIds");
        body.put("action","pass");
        assertThrows(OfficeError.class,()->FoodFlow.Action.parse(body));
        body.put("action","assign");
        body.put("workerId",3);
        for(var time:List.of(0,169,"24",0.1)) {
            body.put("hours",time);
            assertThrows(OfficeError.class,()->FoodFlow.Action.parse(body));
        }
        body.put("hours",168);
        assertEquals(168,FoodFlow.Action.parse(body).hours());
    }
}
