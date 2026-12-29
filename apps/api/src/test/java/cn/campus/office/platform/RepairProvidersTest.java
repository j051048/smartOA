package cn.campus.office.platform;

import java.time.LocalDate;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import cn.campus.office.platform.RepairProviders.ProfileInput;
import cn.campus.office.platform.OfficeSecurity.Ticket;

class RepairProvidersTest {
    private final LocalDate day=LocalDate.of(2026,12,28);
    private final Map<String,Object> external=Map.of("company","示范维保公司","contact","张师傅",
        "phone","000-00001","expiresOn","2026-12-28","enabled",true);

    @Test void workerRolesCannotBeCombinedOrUsedToAccessOfficeServices() {
        for(String role:List.of("repairer","vendor")) {
            assertEquals(List.of(role),DirectoryApi.validateRoles(List.of(role)));
            for(String other:OfficeStore.ROLES)
                assertThrows(OfficeError.class,()->DirectoryApi.validateRoles(List.of(role,other)));
            var user=PilotTest.person(1,2,role);
            assertTrue(user.repairWorker());
            assertFalse(OfficeSecurity.officeUser(new Ticket("",user)));
            for(int stage=1;stage<=4;stage++) assertFalse(user.eligible(stage,2));
        }
        assertTrue(OfficeSecurity.officeUser(new Ticket("",PilotTest.person(2,2,"teacher"))));
        assertFalse(OfficeSecurity.officeUser("anonymousUser"));
    }
    @Test void rosterIsPrivate() {
        var directory=new RepairProviders(null);
        for(String role:List.of("repairer","vendor","teacher","department_head","finance","school_leader")) {
            var ticket=new Ticket("",PilotTest.person(1,1,role));
            assertEquals(403,assertThrows(OfficeError.class,()->directory.list(ticket)).status);
        }
    }
    @Test void inclusiveExpiryAndDisabledAccounts() {
        assertEquals(day,ProfileInput.parse(external,"external",day).expires());
        assertTrue(RepairProviders.isAvailable(true,true,"external",day,day));
        assertFalse(RepairProviders.isAvailable(true,true,"external",day,day.plusDays(1)));
        assertFalse(RepairProviders.isAvailable(true,true,"external",null,day));
        assertFalse(RepairProviders.isAvailable(false,true,"external",day,day));
        assertFalse(RepairProviders.isAvailable(true,false,"external",day,day));
        assertTrue(RepairProviders.isAvailable(true,true,"internal",null,day));
    }
    @Test void registrationsRequireContractAndContactDetails() {
        for(String field:external.keySet()) {
            var data=new HashMap<>(external);
            data.remove(field);
            assertThrows(OfficeError.class,()->ProfileInput.parse(data,"external",day));
        }
        for(var bad:Map.<String,Object>of("phone","(---)","expiresOn","2026-02-29","company"," ",
                "enabled","true","kind","internal","id",7,"contact","赵".repeat(61)).entrySet()) {
            var data=new HashMap<>(external);
            data.put(bad.getKey(),bad.getValue());
            assertThrows(OfficeError.class,()->ProfileInput.parse(data,"external",day));
        }
        assertThrows(OfficeError.class,()->ProfileInput.parse(external,"external",day.plusDays(1)));
    }
    @Test void internalAccountsDoNotNeedContractsAndRevocationAllowsExpiredRegistration() {
        var data=new HashMap<>(external);
        data.put("company",""); data.put("expiresOn","");
        var internal=ProfileInput.parse(data,"internal",day);
        assertNull(internal.expires());
        assertEquals("",internal.company());
        data.putAll(external);
        data.put("enabled",false);
        assertFalse(ProfileInput.parse(data,"external",day.plusDays(1)).enabled());
        assertFalse(ProfileInput.parse(Map.of("enabled",false),"external",day).enabled());
    }
}
