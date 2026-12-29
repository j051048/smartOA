package cn.campus.office.platform;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import org.junit.jupiter.api.Test;

class OfficeSecurityQaTest {
    private static final String RAW_TOKEN = "QA-TOP-SECRET-TOKEN-9f2c7d81";

    private static OfficeSecurity.Ticket ticket(String... roles) {
        var account = new OfficeStore.Account(7L, "qa", "测试用户", 100L, "校办", List.of(roles), true);
        return new OfficeSecurity.Ticket(RAW_TOKEN, account);
    }

    @Test
    void ticketToStringNeverLeaksBearerToken() {
        String rendered = ticket("teacher").toString();
        assertEquals("campus-user:7", rendered);
        assertFalse(rendered.contains(RAW_TOKEN));
        assertFalse(rendered.contains("SECRET"));
    }

    @Test
    void officeUserAcceptsOfficeStaffOnly() {
        assertTrue(OfficeSecurity.officeUser(ticket("teacher")));
        assertTrue(OfficeSecurity.officeUser(ticket("department_head")));
        assertTrue(OfficeSecurity.officeUser(ticket("finance")));
        assertTrue(OfficeSecurity.officeUser(ticket("super_admin")));
        assertFalse(OfficeSecurity.officeUser(ticket("teacher", "repairer", "administrator")));
    }

    @Test
    void officeUserRejectsRepairWorkersAndForeignPrincipals() {
        assertFalse(OfficeSecurity.officeUser(ticket("repairer")));
        assertFalse(OfficeSecurity.officeUser(ticket("vendor")));
        assertFalse(OfficeSecurity.officeUser(ticket("repairer", "teacher")));
        assertFalse(OfficeSecurity.officeUser(ticket("vendor", "super_admin")));
        assertFalse(OfficeSecurity.officeUser("campus-user:7"));
        assertFalse(OfficeSecurity.officeUser(null));
    }

    @Test
    void accountRepairWorkerBoundaryAndRoleLookup() {
        OfficeStore.Account repairer = ticket("repairer").user();
        OfficeStore.Account vendor = ticket("vendor").user();
        OfficeStore.Account office = ticket("teacher", "administrator").user();
        assertTrue(repairer.repairWorker());
        assertTrue(vendor.repairWorker());
        assertFalse(office.repairWorker());
        assertFalse(ticket().user().repairWorker());
        assertTrue(office.has("teacher"));
        assertFalse(office.has("repairer"));
        assertFalse(office.has(""));
    }
}
