package cn.campus.office.platform;

import tools.jackson.databind.ObjectMapper;
import java.util.*;
import org.junit.jupiter.api.Test;
import static cn.campus.office.platform.Resubmissions.*;
import static org.junit.jupiter.api.Assertions.*;

class ResubmissionsTest {
    private static Map<String,Object> body() {
        return new HashMap<>(Map.of("category","procurement","amountCents",10000,"title","采购","description","办公用品",
            "requestId","retry-draft-001","attachmentIds",List.of(3),"materialCodes",List.of("voucher"),
            "ruleVersion",3,"previousId",6));
    }

    @Test void draftAndSubmissionUseSameNoteWithOldJsonCompatible() {
        var map=body();
        var mapper=new ObjectMapper();
        var empty=DraftInput.parse(map,false).form();
        assertFalse(mapper.writeValueAsString(empty).contains("resubmissionNote"));
        var legacy=mapper.readValue(mapper.writeValueAsString(empty),DraftInput.Form.class);
        assertFalse(legacy.fields(6L,null).containsKey("resubmissionNote"));
        map.put("resubmissionNote"," 补正金额并替换发票 ");
        var saved=DraftInput.parse(map,false);
        ClaimsApi.Submission.parse(map);
        assertEquals("补正金额并替换发票",saved.form().fields(6L,null).get("resubmissionNote"));
        assertEquals(saved.form().resubmissionNote(),note(map));
        assertNotEquals(mapper.writeValueAsString(empty),mapper.writeValueAsString(saved.form()));
        for (Object bad:List.of("长".repeat(1001),42,true,"中\0文")) {
            map.put("resubmissionNote",bad);
            assertThrows(OfficeError.class,()->DraftInput.parse(map,false));
            assertThrows(OfficeError.class,()->note(map));
        }
        map.put("resubmissionNote","   ");
        assertEquals("",note(map));
        map.remove("previousId");
        assertThrows(OfficeError.class,()->note(map));
    }

    private static Version version(int n,Proof... files) {
        return new Version(n,new Summary("第"+n+"轮","说明","procurement",n*500,n),"补正"+n,List.of(files));
    }

    @Test void compareByOriginalIdentityNotDisplayName() {
        var before=version(1,new Proof("keep","invoice","发票"),new Proof("class","voucher","通用"),
            new Proof("out","receipt","签收.pdf"),new Proof("delete","minutes","纪要"));
        var after=version(2,new Proof("class","contract","合同"),new Proof("in","receipt","签收.pdf"),
            new Proof("keep","invoice","发票"),new Proof("addition","other","其他"));
        var result=compare(before,after,"核对总额");
        assertEquals(500,result.before().amountCents());
        assertEquals(1000,result.after().amountCents());
        assertEquals("补正2",result.note());
        assertEquals("核对总额",result.reason());
        assertEquals(List.of("kept","reclassified","replaced","removed","added"),
            result.files().stream().map(Change::change).toList());
        assertNull(result.files().get(3).after());
        assertNull(result.files().getLast().before());
        var restricted=compare(null,after,"核对总额");
        assertNull(restricted.before());
        assertTrue(restricted.files().isEmpty());
        assertFalse(new ObjectMapper().writeValueAsString(result).contains("object_key"));
    }

    @Test void noInventedMappingWhenMultipleNewFilesShareAType() {
        var result=compare(version(1,new Proof("1","invoice","发票1")),
            version(2,new Proof("2","invoice","发票2"),new Proof("3","invoice","发票3")),"分两张开票");
        assertEquals(List.of("removed","added","added"),result.files().stream().map(Change::change).toList());
    }
}
