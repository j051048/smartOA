package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import cn.campus.office.platform.AdviceEvidence.Hint;
import static cn.campus.office.ai.CampusAiProvider.*;
import static org.junit.jupiter.api.Assertions.*;

class AdviceFeedbackTest {
    @Test void onlyVerifiedModelSuggestionsCanExposeFeedback() {
        var hint=new Hint(Field.AMOUNT,Fact.CONFLICT,List.of("invoice_amount_mismatch"),
            "金额依据","存在差额","请核对发票",true,null);
        var plan=new AdvicePlan("voucher",Task.INVOICE,"rev",List.of(hint),true);
        var request=plan.project();
        var invalid=plan.resolved(request,Map.of(Field.AMOUNT,Advice.ADD_INVOICE));
        for(var report:List.of(plan.pending(),plan.local("本地规则"),invalid)) {
            assertSame(report,report.withFeedback(1L,"partial","logic"));
            assertNull(report.adviceId());
        }
        var ready=plan.resolved(request,Map.of(Field.AMOUNT,Advice.VERIFY_AMOUNT));
        var first=ready.withFeedback(7L,"wrong","amount");
        assertEquals(7L,first.adviceId());
        assertEquals("wrong",first.rating());
        assertEquals("amount",first.reason());
        var corrected=first.withFeedback(7L,"accurate",null);
        assertEquals("accurate",corrected.rating());
        assertNull(corrected.reason());
        assertEquals(ready.items(),corrected.items());
        assertTrue(corrected.manualReview());
    }

    @Test void acceptsOnlyStructuredChoicesAndPositiveNumericIds() {
        var input=Map.of("scene","voucher","claimId",11,"revision",3);
        var body=new HashMap<String,Object>(Map.of("input",input,"adviceId",7));
        for(String rating:List.of("accurate","partial","wrong")) {
            body.put("rating",rating);
            for(String reason:Arrays.asList(null,"amount","material","logic","other")) {
                body.put("reason",reason);
                var parsed=AdviceFeedback.parse(body);
                assertEquals(input,parsed.input());
                assertEquals(new AdviceFeedback.Rating(7L,rating,reason),parsed.value());
            }
        }
        for(var bad:List.of(Map.of("input","原文"),Map.of("adviceId","7"),Map.of("adviceId",0),
            Map.of("rating","wrong "),Map.of("reason",1),Map.of("reason","票号"),Map.of("note","自由文本"))) {
            var modified=new HashMap<>(body);
            modified.putAll(bad);
            assertEquals(400,assertThrows(OfficeError.class,()->AdviceFeedback.parse(modified)).status);
        }
        for(String key:body.keySet()) {
            var modified=new HashMap<>(body);
            modified.remove(key);
            assertThrows(OfficeError.class,()->AdviceFeedback.parse(modified));
        }
    }
}
