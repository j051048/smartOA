package cn.campus.office.platform;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.OfficeStore.Account;
import static org.junit.jupiter.api.Assertions.*;

class MaintenanceTest {
    private static Account user(String role,boolean active) {
        return new Account(1,"qa","QA",1,"校办",List.of(role),active);
    }
    @Test void deniesReadAndMutationToBusinessManagersBeforeAnyDatabaseAccess() {
        var api=new MaintenanceApi(null,null);
        for(var actor:List.of(user("administrator",true),user("finance",true),user("school_leader",true),
                user("teacher",true),user("super_admin",false))) {
            var ticket=new Ticket("test",actor);
            assertEquals(403,assertThrows(OfficeError.class,()->api.read(ticket)).status);
            for(String action:List.of("preview","apply","sync"))
                assertEquals(403,assertThrows(OfficeError.class,()->api.run(ticket,Map.of("action",action))).status);
        }
        assertDoesNotThrow(()->MaintenanceApi.authorize(user("super_admin",true)));
    }
    @Test void clientCannotSetRetentionOrPurgePermission() {
        var api=new MaintenanceApi(null,null);
        var root=new Ticket("test",user("super_admin",true));
        assertEquals(400,assertThrows(OfficeError.class,()->api.run(root,Map.of("action","apply","retentionDays",0))).status);
        assertEquals(400,assertThrows(OfficeError.class,()->api.run(root,Map.of("action","apply","purgeEnabled",true))).status);
        assertEquals(400,assertThrows(OfficeError.class,()->api.run(root,Map.of())).status);
    }
    @Test void invalidSettingsAndDisabledDeletionFailClosed() {
        var store=new OfficeStore(null);
        assertThrows(IllegalArgumentException.class,()->new MaintenanceJobs(store,0,"true"));
        assertThrows(IllegalArgumentException.class,()->new MaintenanceJobs(store,3651,"false"));
        for(String unsafe:List.of("yes","1","","on","true "))
            assertThrows(IllegalArgumentException.class,()->new MaintenanceJobs(store,30,unsafe));
        var jobs=new MaintenanceJobs(store,30,"false");
        assertEquals(409,assertThrows(OfficeError.class,()->jobs.clean(1L,true)).status);
        assertDoesNotThrow(()->new MaintenanceJobs(store,1,"true"));
        assertDoesNotThrow(()->new MaintenanceJobs(store,3650,"false"));
    }
    @Test void persistedTerminalStatesNeverReopenOrAllowActionsOnClockChange() {
        var start=LocalDateTime.of(2027,1,2,9,30);
        var slot=new VenueRules.Slot(1,start,start.plusHours(1),8);
        for(String terminal:List.of("completed","expired","cancelled")) {
            for(var now:List.of(start.minusDays(1),start,slot.end(),start.plusDays(1))) {
                assertEquals(terminal,VenueRules.state(terminal,slot,now));
                assertTrue(VenueRules.actions(terminal,true,true,false,start,now).isEmpty());
                assertTrue(VenueRules.actions(terminal,true,false,true,start,now).isEmpty());
            }
        }
    }
}
