package cn.campus.office.platform;

import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class ReviewDaysTest {
    private static OfficeStore.Account account(boolean enabled,String... roles) {
        return new OfficeStore.Account(1,"u","测试教师",1,"教学部",List.of(roles),enabled);
    }
    @Test void requireActiveReviewerAndExcludeIncompatibleRoles() {
        for(String role:OfficeStore.STEPS)
            assertTrue(ClaimAccess.hasReviewOverview(account(true,"teacher",role)));
        for(String blocked:List.of("super_admin","administrator","repairer","vendor"))
            assertFalse(ClaimAccess.hasReviewOverview(account(true,blocked,"finance")));
        assertFalse(ClaimAccess.hasReviewOverview(account(true,"teacher")));
        assertFalse(ClaimAccess.hasReviewOverview(account(false,"school_leader")));
    }
    @Test void includeFullWeekAndCurrentMonthAcrossBoundaries() {
        assertEquals(LocalDate.parse("2026-12-28"),ClaimAccess.overviewStart(LocalDate.parse("2027-01-01")));
        assertEquals(LocalDate.parse("2027-01-01"),ClaimAccess.overviewStart(LocalDate.parse("2027-01-04")));
        assertEquals(LocalDate.parse("2024-02-01"),ClaimAccess.overviewStart(LocalDate.parse("2024-02-29")));
    }
}
