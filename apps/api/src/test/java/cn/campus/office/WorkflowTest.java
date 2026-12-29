package cn.campus.office;

import cn.campus.office.reimbursement.ApprovalRound;
import cn.campus.office.reimbursement.MaterialPolicy;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import static cn.campus.office.reimbursement.ApprovalRound.Stage.*;
import static org.junit.jupiter.api.Assertions.*;

class WorkflowTest {
    @ParameterizedTest
    @CsvSource({
        "999999,below_10000", "1000000,boundary", "1000001,from_10000_to_100000",
        "9999999,from_10000_to_100000", "10000000,boundary", "10000001,above_100000"
    })
    void confirmedBandsOnly(long cents, String band) {
        for (String category : new String[]{"procurement","repair","service","rental","travel"}) {
            var result = new MaterialPolicy().preview(category, cents);
            assertEquals(band, result.band());
            assertFalse(result.canSubmit());
            assertTrue(result.reviewRequired());
            assertEquals(4, result.approvalSteps().size());
        }
    }

    @Test
    void skipAndReplayAreRejected() {
        var start = ApprovalRound.start();
        assertThrows(IllegalStateException.class, () -> start.decide(PRINCIPAL, true));
        var second = start.decide(DEPARTMENT, true);
        assertThrows(IllegalStateException.class, () -> second.decide(DEPARTMENT, true));
        var fourth = second.decide(FINANCE, true).decide(SUPERVISOR, true);
        assertEquals(PRINCIPAL, fourth.stage());
        var done = fourth.decide(PRINCIPAL, true);
        assertEquals(APPROVED, done.stage());
        assertThrows(IllegalStateException.class, () -> done.decide(PRINCIPAL, true));
    }

    @Test
    void eachStageCanReturnTheClaim() {
        var current = ApprovalRound.start();
        for (var stage : java.util.List.of(DEPARTMENT, FINANCE, SUPERVISOR, PRINCIPAL)) {
            var rejected = current.decide(stage, false);
            assertEquals(RETURNED, rejected.stage());
            assertThrows(IllegalStateException.class, () -> rejected.decide(stage, true));
            current = current.decide(stage, true);
        }
    }
}
