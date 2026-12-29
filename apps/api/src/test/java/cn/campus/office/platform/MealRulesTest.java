package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class MealRulesTest {
    private static final LocalDate DAY=LocalDate.of(2026,12,29);
    @Test void clockCutoffsKeepSameDayEntryAvailable() {
        for(var slot:List.of("breakfast","lunch","dinner")) {
            var item=new MealRules(DAY,slot,"scheduled");
            assertFalse(item.today(DAY.minusDays(1)));
            assertTrue(item.today(DAY));
            assertFalse(item.late(DAY.atTime(MealRules.ends(slot)).minusNanos(1)));
            assertTrue(item.late(DAY.atTime(MealRules.ends(slot))));
            assertTrue(item.late(DAY.atTime(23,59)));
            assertFalse(item.today(DAY.plusDays(1)));
            assertEquals("missed",item.status(DAY.plusDays(1)));
        }
    }
    @Test void finalStatesDoNotReturnToTheQueue() {
        for(String status:List.of("submitted","abnormal","cancelled")) {
            var entry=new MealRules(DAY,"lunch",status);
            assertFalse(entry.planned(DAY));
            assertFalse(entry.today(DAY));
            assertFalse(entry.late(DAY.plusDays(1).atStartOfDay()));
            assertEquals(status,entry.status(DAY.plusDays(1)));
        }
    }
    @Test void boundedPlanAndNoUntrustedState() {
        var form=new HashMap<String,Object>(Map.of("requestId","meal-20261229","meal","breakfast","date",DAY.toString(),"hallId",1,"userId",2));
        assertEquals(2,MealRules.Plan.parse(form,DAY).user());
        assertThrows(OfficeError.class,()->MealRules.Plan.parse(form,DAY.plusDays(1)));
        assertThrows(OfficeError.class,()->MealRules.Plan.parse(form,DAY.minusDays(366)));
        form.put("meal","brunch");
        assertThrows(OfficeError.class,()->MealRules.Plan.parse(form,DAY));
        form.put("meal","lunch");
        form.put("state","submitted");
        assertThrows(OfficeError.class,()->MealRules.Plan.parse(form,DAY));
    }
    @Test void reportReferencesCannotBeForged() {
        var fields=new HashMap<String,Object>(Map.of("version",1,"note","现场记录","abnormal",true,"attachmentIds",List.of(1,2)));
        assertTrue(MealRules.Report.parse(new Fields(fields)).abnormal());
        fields.put("caseId",1);
        assertThrows(OfficeError.class,()->MealRules.Report.parse(new Fields(fields)));
        fields.remove("caseId"); fields.put("attachmentIds",List.of(1,1));
        assertThrows(OfficeError.class,()->MealRules.Report.parse(new Fields(fields)));
    }
    @Test void agencyDatesIncludeBothEndpoints() {
        MealDuties.period(DAY,DAY,DAY);
        MealDuties.period(DAY,DAY,DAY.plusDays(365));
        assertThrows(OfficeError.class,()->MealDuties.period(DAY,DAY,DAY.plusDays(366)));
        assertThrows(OfficeError.class,()->MealDuties.period(DAY,DAY.minusDays(1),DAY));
        assertThrows(OfficeError.class,()->MealDuties.period(DAY,DAY.plusDays(1),DAY));
    }
    @Test void pastRectifiersCannotVerifyAfterBeingReplaced() {
        var flow=new FoodFlow(1,2,4,"verify",Instant.now(),false,3,Set.of(2L,5L,6L));
        for(long i=1;i<=6;i++) {
            assertFalse(flow.full(i,"review"));
            assertFalse(flow.responsible(i,"review"));
        }
        assertTrue(flow.responsible(7,"review"));
    }
}
