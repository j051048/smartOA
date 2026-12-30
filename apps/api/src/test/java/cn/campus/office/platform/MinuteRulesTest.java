package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.MinuteRules.*;

class MinuteRulesTest {
    private static final String KEY="test-request-01";
    @Test void pendingAndReturnedBelongToOneTeacherAndNeedEscalationOnlyForExceptions() {
        for(String state:List.of("pending","returned")) {
            assertTrue(todo(true,state,true,false));
            assertFalse(todo(false,state,true,false));
            assertTrue(todo(false,state,false,false));
            assertTrue(todo(false,state,true,true));
            assertEquals(List.of("feedback"),actions(true,state,true,true));
            assertEquals(List.of("remind","reassign"),actions(false,state,true,false));
            assertEquals(List.of("reassign"),actions(false,state,true,true));
            assertEquals(List.of("reassign"),actions(false,state,false,false));
        }
    }
    @Test void acceptanceIsIndependentAndFinal() {
        assertFalse(todo(true,"submitted",true,false));
        assertTrue(todo(false,"submitted",false,false));
        assertEquals(List.of("accept","return"),actions(false,"submitted",false,false));
        assertTrue(actions(true,"submitted",true,false).isEmpty());
        for(boolean mine:List.of(true,false)){
            assertFalse(todo(mine,"accepted",false,true));
            assertTrue(actions(mine,"accepted",true,false).isEmpty());
        }
    }
    @Test void emptyMinutesAreDifferentFromNoNewAssignments() {
        var request=Map.<String,Object>of("requestId",KEY,"tasks",List.of(),"body","形成会议决议");
        assertTrue(Batch.parse(request,true).tasks().isEmpty());
        assertThrows(OfficeError.class,()->Batch.parse(Map.of("requestId",KEY,"tasks",List.of()),false));
        var item=Map.of("title","整理","assigneeId",3,"due","2027-01-02");
        assertThrows(OfficeError.class,()->Batch.parse(Map.of("requestId",KEY,"tasks",List.of(item,item)),false));
    }
    @Test void preventChangingOwnerOrBindingFilesDuringReview() {
        var request=new HashMap<String,Object>(Map.of("requestId",KEY,"version",2,"action","accept"));
        assertEquals("",Decision.parse(request).note());
        request.put("assigneeId",3);
        assertThrows(OfficeError.class,()->Decision.parse(request));
        request.remove("assigneeId");
        request.put("attachmentIds",List.of(1,2));
        assertThrows(OfficeError.class,()->Decision.parse(request));
        request.put("action","feedback");
        assertThrows(OfficeError.class,()->Decision.parse(request));
        request.put("note","已完成");
        assertEquals(List.of(1L,2L),Decision.parse(request).files());
    }
}
