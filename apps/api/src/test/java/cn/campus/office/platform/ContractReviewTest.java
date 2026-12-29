package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.ContractReview.*;

class ContractReviewTest {
    private static List<Map<String,String>> choices() {
        return new ArrayList<>(CODES.stream().map(code->Map.of("code",code,"decision","confirmed","note","")).toList());
    }
    private static Map<String,Object> body(Object decisions) {
        return new HashMap<>(Map.<String,Object>of("taskId",5,"attempt",1,"manual",false,"summary","已对照原件","decisions",decisions));
    }
    @Test void sixDistinctChoicesAndReasonRequiredForChanges() {
        var items=choices();
        assertEquals(6,Disposition.parse(body(items)).decisions().size());
        items.set(0,items.get(1));
        assertThrows(OfficeError.class,()->Disposition.parse(body(items)));
        for(String option:List.of("corrected","dismissed")) {
            items.set(0,Map.of("code",CODES.getFirst(),"decision",option,"note","  "));
            assertThrows(OfficeError.class,()->Disposition.parse(body(items)));
            items.set(0,Map.of("code",CODES.getFirst(),"decision",option,"note","已核实补充条款"));
            assertEquals(option,Disposition.parse(body(items)).decisions().getFirst().decision());
        }
    }
    @Test void manualCannotMixWithAutomaticOrForgeIdentity() {
        var form=body(choices());
        form.put("manual",true);
        assertThrows(OfficeError.class,()->Disposition.parse(form));
        form.put("decisions",List.of());
        form.put("attempt",0);
        assertTrue(Disposition.parse(form).manual());
        form.put("reviewer","伪造");
        assertThrows(OfficeError.class,()->Disposition.parse(form));
        form.remove("reviewer");
        form.put("summary"," ");
        assertThrows(OfficeError.class,()->Disposition.parse(form));
    }
    @Test void rejectMissingOrOutOfBoundsEvidence() {
        var good=new Evidence(1,1,"原文",0.92,List.of(0.0,0.1,0.6,1.0));
        assertTrue(good.valid(1));
        assertFalse(good.valid(0));
        for(var box:List.of(List.of(1d,0d,0.2,1d),List.of(-0.1,0d,1d,1d),List.of(0d,1.1,0.2,1d)))
            assertFalse(new Evidence(1,1,"原文",0.92,box).valid(1));
        assertFalse(new Finding("payment","付款","high","说明","建议",List.of()).valid(1));
    }
    @Test void summaryIsSeparatedFromOriginAndPrivateText() {
        var findings=CODES.stream().map(c->new Finding(c,c,"high","保密原因","保密建议",
            List.of(new Evidence(1,1,"合同原文",0.9,List.of(0d,0d,1d,1d))))).toList();
        var data=new Analysis("学校甲","供应商乙","A",200000L,List.of("原始提示"),findings);
        assertTrue(data.valid(1));
        var summary=data.forViewer(true,200000,false);
        assertNull(summary.partyA());
        assertNull(summary.amountCents());
        assertTrue(summary.findings().stream().allMatch(f->f.evidence().isEmpty() && !f.reason().contains("保密")));
        assertTrue(data.forViewer(false,200001,false).notices().getLast().contains("0.01"));
        assertEquals(1,data.notices().size());
        assertFalse(FinanceWorker.eligible("contract"));
    }
}
