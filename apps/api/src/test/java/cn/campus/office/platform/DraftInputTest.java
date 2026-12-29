package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class DraftInputTest {
    private Map<String,Object> form() {
        return new HashMap<>(Map.of("category","procurement","amountCents",0,"title","","description","",
            "requestId","claim-draft-test","attachmentIds",List.of(1,2),"materialCodes",List.of("","voucher")));
    }

    @Test void partialSaveIsNotAClaim() {
        var body=form();
        var input=DraftInput.parse(body,false);
        assertEquals(0,input.form().amountCents());
        assertEquals(List.of(1L,2L),input.attachmentIds());
        assertThrows(OfficeError.class,()->ClaimsApi.Submission.parse(body));
        assertThrows(OfficeError.class,()->DraftInput.parse(body,true));
        body.put("version",1);
        assertEquals(1,DraftInput.parse(body,true).version());
        assertThrows(OfficeError.class,()->DraftInput.parse(body,false));
    }

    @Test void rejectUntrustedOrMalformedData() {
        for(var item:List.of(Map.entry("attachmentIds",List.of(1,1)),Map.entry("attachmentIds",List.of(1,"2")),
            Map.entry("materialCodes",List.of("invoice")),Map.entry("materialCodes",List.of("contract","../")),
            Map.entry("amountCents",-1),Map.entry("amountCents",1.1),Map.entry("amountCents",100_000_000_000L),
            Map.entry("ownerId",3),Map.entry("previousId",false),Map.entry("title","长".repeat(101)),
            Map.entry("budgetYear",2026),Map.entry("state","approved"),Map.entry("category","invalid"))) {
            var body=form();
            body.put(item.getKey(),item.getValue());
            assertThrows(OfficeError.class,()->DraftInput.parse(body,false),item.getKey());
        }
    }

    @Test void preserveFundingAndSourceAcrossDevices() {
        var body=form();
        body.putAll(Map.of("budgetYear",2026,"budgetVersion",2,"projectCode","EDU-01","previousId",8L,
            "repairId",5L,"category","repair","ruleVersion",3));
        var draft=DraftInput.parse(body,false);
        var result=draft.form().fields(draft.previousId(),draft.repairId());
        for(String key:List.of("budgetYear","budgetVersion","projectCode","previousId","repairId","category"))
            assertEquals(body.get(key),result.get(key));
        assertEquals(3L,result.get("ruleVersion"));
        assertFalse(result.containsKey("requestId"));
    }
}
