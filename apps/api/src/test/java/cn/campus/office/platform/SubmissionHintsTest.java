package cn.campus.office.platform;

import java.util.List;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.SubmissionHints.*;

class SubmissionHintsTest {
    @Test void majorityOnlyNoCrossProjectGuess() {
        var a=new Prior("repair","A");
        var b=new Prior("service","B");
        assertNull(prefer(List.of(a)));
        assertNull(prefer(List.of(a,b)));
        assertEquals(new Preference("repair","A",2,3),prefer(List.of(a,b,a)));
        assertEquals(new Preference("repair",null,2,3),prefer(List.of(a,b,new Prior("repair",null))));
        assertEquals(new Preference("repair",null,2,2),prefer(List.of(a,new Prior("repair","C"))));
    }
    @Test void routeHidesNamesAndShowsAdditionalSigners() {
        assertEquals(List.of("部门负责人","财务人员（另有 1 人会签）","校领导"),describe(List.of(
            new FlowRules.Step(1,12,"张","primary"),new FlowRules.Step(2,13,"王","primary"),
            new FlowRules.Step(2,18,"赵","co"),new FlowRules.Step(4,14,"林","primary"))));
    }
}
