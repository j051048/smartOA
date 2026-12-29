package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import cn.campus.office.platform.OfficeStore.Account;

class PilotTest {
    static Account person(long id,long dept,String... roles) {
        return new Account(id,"user"+id,"示例",dept,"示例部门",List.of(roles),true);
    }
    private final Account teacher=person(1,1,"teacher","department_head");
    private final Account flexible=person(2,1,"department_head","finance");
    private final Account leader=person(3,1,"supervising_leader");
    private final Account principal=person(4,2,"school_leader");
    @Test void separatePeopleEvenIfOneHasTwoJobs() {
        var head=person(5,1,"department_head");
        assertEquals(List.of(head,flexible,leader,principal),Routing.assign(teacher,List.of(teacher,flexible,leader,principal,head)));
    }
    @Test void noSelfApprovalOrDoubleCounting() {
        assertThrows(OfficeError.class,()->Routing.assign(teacher,List.of(teacher,flexible,leader,principal)));
    }
    @Test void noCrossDepartment() {
        assertFalse(person(5,2,"department_head").eligible(1,1));
        assertFalse(person(5,2,"supervising_leader").eligible(3,1));
        assertTrue(person(5,2,"finance").eligible(2,1));
        assertTrue(principal.eligible(4,1));
    }
    @Test void roleValidation() {
        assertThrows(OfficeError.class,()->DirectoryApi.validateRoles(List.of("teacher","administrator")));
        assertThrows(OfficeError.class,()->DirectoryApi.validateRoles(List.of("teacher","teacher")));
        assertThrows(OfficeError.class,()->DirectoryApi.validateRoles(List.of("fake")));
    }
    @Test void amountsAndIdentifiersAreStrict() {
        for(Object bad:List.of(0,-1,0.5,"123",true)) assertThrows(OfficeError.class,()->Fields.positive(bad));
        assertEquals(12850,Fields.positive(12850L));
    }
    @Test void cannotForgeApproval() {
        var body=Map.<String,Object>of("stage",1,"actorId",2);
        assertThrows(OfficeError.class,()->new Fields(body).only("stage","decision","opinion"));
    }
    @Test void rejectMissingOrDuplicateProofs() {
        for(List<?> ids:List.of(List.of(),List.of(2,2),List.of("1"))) {
            var body=Map.<String,Object>of("title","文具","amountCents",12850,"category","procurement","description","示例",
               "requestId","123456789012","attachmentIds",ids);
            assertThrows(OfficeError.class,()->ClaimsApi.Submission.parse(body));
        }
    }
    @Test void rejectBadFileNameAndContent() {
        byte[] data="%PDF-1.4\n%%EOF\n".getBytes();
        assertThrows(OfficeError.class,()->AttachmentsApi.mediaType("../bad.pdf",data));
        assertThrows(OfficeError.class,()->AttachmentsApi.mediaType("bad.png",data));
        assertThrows(OfficeError.class,()->AttachmentsApi.mediaType("bad.pdf",new byte[42]));
    }
}
