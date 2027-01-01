package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.util.LinkedMultiValueMap;
import cn.campus.office.platform.MaterialPreviews.Probe;
import cn.campus.office.platform.MaterialPreviews.Status;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static org.junit.jupiter.api.Assertions.*;

class MaterialPreviewStatusTest {
    private final Ticket teacher=new Ticket("session",PilotTest.person(42,1,"teacher","finance"));
    private final LinkedMultiValueMap<String,String> query=new LinkedMultiValueMap<>();
    private List<Probe> found=List.of();
    private int reads;
    private final MaterialPreviewApi api=new MaterialPreviewApi(null,
        new MaterialPreviews(null,null,null,null,null) {
            @Override List<Probe> probes(long owner,List<Long> ids) {
                assertEquals(teacher.user().id(),owner);
                assertEquals(List.of(31L,8L,7L,11L),ids);
                reads++;
                return found;
            }
        },null);

    @Test void onePrivateReadInClientOrderWithNoAnnotationsOrCaching() {
        query.set("ids","31,8,7,11");
        found=List.of(new Probe(7,"running",0,true),new Probe(8,"queued",0,true),
            new Probe(11,"failed",0,true),new Probe(31,"ready",3,true));
        var result=api.progress(teacher,query);
        assertEquals(1,reads);
        assertEquals("no-store",result.getHeaders().getCacheControl());
        assertEquals(List.of(new Status(31,"ready",3),new Status(8,"running",0),
            new Status(7,"running",0),new Status(11,"failed",0)),result.getBody().items());
        assertEquals(List.of("taskId","state","version"),
            Arrays.stream(Status.class.getRecordComponents()).map(c->c.getName()).toList());
    }

    @Test void visibilityIsCheckedForTheWholeBatchBeforeSignallingAnOldVersion() {
        query.set("ids","31,8,7,11");
        var rows=List.of(new Probe(31,"ready",0,false),new Probe(8,"queued",0,true),
            new Probe(7,"running",0,true),new Probe(11,"ready",1,true));
        found=rows.subList(0,3);
        assertEquals(403,assertThrows(OfficeError.class,()->api.progress(teacher,query)).status);
        found=rows;
        assertEquals(409,assertThrows(OfficeError.class,()->api.progress(teacher,query)).status);
    }

    @Test void cannotSupplyAnOwnerOrPollAsUnrelatedRoles() {
        query.set("ids","31,8,7,11");
        for(String role:List.of("finance","vendor","repairer","administrator","super_admin")) {
            var roles=role.equals("finance")?new String[]{role}:new String[]{"teacher",role};
            var actor=new Ticket("other",PilotTest.person(81,2,roles));
            assertEquals(403,assertThrows(OfficeError.class,()->api.progress(actor,query)).status);
        }
        query.add("ownerId","99");
        assertEquals(400,assertThrows(OfficeError.class,()->api.progress(teacher,query)).status);
        query.remove("ownerId");
        query.add("ids","1");
        assertEquals(400,assertThrows(OfficeError.class,()->api.progress(teacher,query)).status);
        assertEquals(0,reads);
    }

    @Test void rejectsMalformedDuplicateSkippedAndOversizedTaskLists() {
        assertEquals(400,assertThrows(OfficeError.class,()->api.progress(teacher,query)).status);
        for(String text:List.of("","0","-1","2,2","3,","1,,3","03","1, 2","1.1","1,0",
            "1,2,3,4,5,6,7,8,9","9223372036854775808","1".repeat(160))) {
            query.set("ids",text);
            assertEquals(400,assertThrows(OfficeError.class,()->api.progress(teacher,query)).status,text);
        }
        assertEquals(0,reads);
        assertEquals(List.of(Long.MAX_VALUE),MaterialPreviewApi.taskIds(Long.toString(Long.MAX_VALUE)));
        assertEquals(8,MaterialPreviewApi.taskIds("1,2,3,4,5,6,7,8").size());
    }
}
