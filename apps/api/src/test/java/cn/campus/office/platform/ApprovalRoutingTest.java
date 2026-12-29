package cn.campus.office.platform;

import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import cn.campus.office.platform.OfficeStore.Account;

class ApprovalRoutingTest {
    private static Account person(int id,int unit,String... roles) {
        return new Account(id,"u"+id,"测试"+id,unit,"部门"+unit,List.of(roles),true);
    }
    private final Account owner=person(1,2,"teacher","department_head");
    private final Account head=person(2,2,"department_head","finance");
    private final Account alternate=person(3,2,"department_head");
    private final Account supervisor=person(4,3,"supervising_leader");
    private final Account principal=person(5,4,"school_leader");
    private final List<Account> staff=List.of(owner,head,alternate,supervisor,principal);

    @Test void automaticRouteDoesNotCrossUnitsButANamedSupervisorCan() {
        assertThrows(OfficeError.class,()->Routing.assign(owner,staff));
        assertEquals(List.of(alternate,head,supervisor,principal),
            Routing.assign(owner,staff,Arrays.asList(null,2L,4L,null)));
        assertFalse(Routing.qualified(head,1,3));
    }
    @Test void neverSilentlySwapExplicitSelfOrRepeatApprovals() {
        assertThrows(OfficeError.class,()->Routing.assign(owner,staff,Arrays.asList(1L,2L,4L,null)));
        assertThrows(OfficeError.class,()->Routing.assign(owner,staff,Arrays.asList(2L,null,4L,null)));
        var disabled=new Account(6,"old","离岗",2,"部门2",List.of("supervising_leader"),false);
        assertFalse(Routing.qualified(disabled,3,2));
    }
    @Test void beijingMinuteIsStrictAndStoredAsAnInstant() {
        String when="2027-01-01T01:03";
        var value=ApprovalCenterApi.parse(when);
        assertEquals(Instant.parse("2026-12-31T17:03:00Z"),value.toInstant());
        assertEquals(when,ApprovalCenterApi.local(value));
        for(String bad:List.of("2026-02-29T09:10","2026-12-31T24:00","2026-11-09T09:30Z","2026-12-31 08:30"))
            assertThrows(OfficeError.class,()->ApprovalCenterApi.parse(bad));
    }
}
