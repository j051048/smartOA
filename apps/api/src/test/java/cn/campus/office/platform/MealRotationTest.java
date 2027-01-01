package cn.campus.office.platform;

import java.time.LocalDate;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class MealRotationTest {
    final LocalDate monday=LocalDate.of(2027,1,4);
    Map<String,Object> input() {
        return new HashMap<>(Map.of("requestId","meal-rotation-001","hallId",1,"start","2027-01-04",
            "end","2027-01-08","weekdays",List.of(5,3,1),"meals",List.of("lunch"),"leaders",1,"teachers",1,
            "leaderIds",List.of(11),"teacherIds",List.of(3,2)));
    }
    @Test void rotateInSelectedOrderAndKeepIndependentVacancies() {
        var plan=MealRotation.parse(input(),monday);
        var days=plan.slots();
        var batch=plan.arrange(Map.of(days.getFirst(),new MealRotation.Counts(1,0)),
            Map.of(days.get(1),Set.of(11L,2L),days.getLast(),Set.of(2L,3L)));
        assertEquals(List.of(3L,3L,11L),batch.assignments().stream().map(MealRotation.Assignment::user).toList());
        assertEquals(new MealRotation.Result(3,3,2),batch.result());
    }
    @Test void emptyPoolsStillPublishRequirementsAndExistingExcessDoesNotOffsetOtherPosts() {
        var map=input(); map.put("leaderIds",List.of());map.put("teacherIds",List.of());
        var plan=MealRotation.parse(map,monday);
        var result=plan.arrange(Map.of(plan.slots().getFirst(),new MealRotation.Counts(3,0)),Map.of()).result();
        assertEquals(new MealRotation.Result(3,0,5),result);
    }
    @Test void invalidPeriodsAndDuplicateAssignmentsFailClosed() {
        Map.of("leaderIds",List.of(2),"teacherIds",List.of(3,3),"weekdays",List.of(6,7),
            "end","2027-02-04","meals",List.of("snack"),"leaders",0,"teachers",6,"version",1)
            .forEach((key,value)->{
                var data=input(); data.put(key,value);
                assertThrows(OfficeError.class,()->MealRotation.parse(data,monday),key);
            });
    }
    @Test void noImplicitDelegationOrPrivilegeEscalation() {
        var teacher=new OfficeStore.Account(1,"user","user",1,"unit",List.of("teacher"),true);
        assertEquals("teacher",MealRotation.post(teacher,""));
        assertThrows(OfficeError.class,()->MealRotation.post(teacher,"leader"));
        var head=new OfficeStore.Account(2,"lead","lead",1,"unit",List.of("school_leader"),true);
        assertEquals("leader",MealRotation.post(head,""));
        assertThrows(OfficeError.class,()->MealRotation.post(head,"teacher"));
    }
}
