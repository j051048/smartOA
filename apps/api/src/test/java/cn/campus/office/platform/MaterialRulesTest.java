package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.reimbursement.MaterialPolicy.*;

class MaterialRulesTest {
    private static Map<String,Object> item(String code,String label,Object min,Object max) {
        return Map.of("code",code,"label",label,"min",min,"max",max);
    }
    private static final Map<String,Object> invoice=item("invoice","发票",1,2);
    private static Map<String,Object> band(String category,Object from,long to,Object... items) {
        return Map.of("category",category,"fromCents",from,"toCents",to,"requirements",List.of(items));
    }
    private static MaterialRules parse(Object... bands) {
        var rules=new ArrayList<>(List.of(bands));
        for(String c:CATEGORIES) if(!c.equals("travel")) rules.add(band(c,1,MAX_CENTS,invoice));
        return MaterialRules.parse(new Fields(Map.of("name","试点","rules",rules)));
    }

    @Test void adjacentInclusiveRanges() {
        var policy=parse(band("travel",100,MAX_CENTS,invoice,item("itinerary","行程单",0,1)),
            band("travel",1,99,item("receipt","收据",1,8)));
        assertEquals(99,policy.match("travel",1).toCents());
        policy.match("travel",99).check(List.of("receipt"));
        var rule=policy.match("travel",100);
        assertEquals(MAX_CENTS,rule.toCents());
        rule.check(List.of("invoice","itinerary","invoice"));
        rule.check(List.of("invoice"));
        for(var codes:List.of(List.of("itinerary"),List.of("invoice","unlisted"),List.of("invoice","invoice","invoice")))
            assertThrows(OfficeError.class,()->rule.check(codes));
        assertThrows(OfficeError.class,()->policy.match("other",1));
        assertThrows(OfficeError.class,()->policy.match("repair",MAX_CENTS+1));
    }
    @Test void gapsOverlapAndMoneyTypes() {
        assertThrows(OfficeError.class,()->parse());
        for(var from:List.of(99,101,"100",100.0,true))
            assertThrows(OfficeError.class,()->parse(band("travel",1,99,invoice),band("travel",from,MAX_CENTS,invoice)));
        for(var end:List.of(MAX_CENTS-1,MAX_CENTS+1))
            assertThrows(OfficeError.class,()->parse(band("travel",1,end,invoice)));
    }
    private static Map<String,Object> confirmed(String key,long from,long to,boolean confirmed,Object... items) {
        var rule=new HashMap<>(band(key,from,to,items));
        rule.put("confirmed",confirmed);
        return rule;
    }
    private static MaterialRules formal(Object... purchase) {
        var rules=new ArrayList<>(List.of(purchase));
        for(String c:CATEGORIES) if(!c.equals("procurement")) rules.add(confirmed(c,1,MAX_CENTS,true,invoice));
        return MaterialRules.parse(new Fields(Map.of("name","校内测试","formal",true,"rules",rules)));
    }
    @Test void formalSubmissionRequiresExactApplicationMinutesAndCurrentConfirmedBand() {
        var rules=formal(
            confirmed("procurement",1,999999,false,invoice),
            confirmed("procurement",1000000,2999999,true,invoice,item("application_a","申请 A",1,1)),
            confirmed("procurement",3000000,4999999,true,invoice,item("application_b","申请 B",1,1)),
            confirmed("procurement",5000000,10000000,true,invoice,item("application_c","申请 C",1,1),item("minutes","纪要",1,2)),
            confirmed("procurement",10000001,MAX_CENTS,false,invoice));
        var edition=new MaterialCatalog.Edition(55,100000,
            new MaterialCatalog.Policy(7,rules.name(),"now","配置员",rules.rules(),true,"合成测试文件"));
        for(long cents:List.of(999999L,10000001L))
            assertThrows(OfficeError.class,()->edition.checkSubmission(7,"procurement",cents));
        assertThrows(OfficeError.class,()->edition.checkSubmission(6,"procurement",1000000));
        for(long cents:List.of(1000000L,1000001L,2999999L,3000000L,3000001L,4999999L,5000000L,5000001L,9999999L,10000000L)) {
            edition.checkSubmission(7,"procurement",cents);
            var rule=edition.match("procurement",cents);
            if(cents<3000000) rule.check(List.of("invoice","application_a"));
            else if(cents<5000000) rule.check(List.of("invoice","application_b"));
            else {
                rule.check(List.of("invoice","application_c","minutes"));
                assertThrows(OfficeError.class,()->rule.check(List.of("invoice","application_c")));
                assertThrows(OfficeError.class,()->rule.check(List.of("invoice","application_b","minutes")));
            }
        }
        edition.checkSubmission(7,"travel",999999);
    }
    @Test void explicitConfirmationAndSingleRequiredFormPreventAmbiguousPublication() {
        assertThrows(OfficeError.class,()->formal(band("procurement",1,MAX_CENTS,invoice)));
        assertThrows(OfficeError.class,()->formal(confirmed("procurement",1,MAX_CENTS,true,item("voucher","凭证",1,8))));
        assertThrows(OfficeError.class,()->formal(confirmed("procurement",1,MAX_CENTS,true,
            invoice,item("application_a","A",1,1),item("application_b","B",1,1))));
        for(int min:List.of(0,1)) assertThrows(OfficeError.class,()->formal(
            confirmed("procurement",1,MAX_CENTS,true,invoice,item("application_c","C",min,2))));
        assertThrows(OfficeError.class,()->parse(confirmed("travel",1,MAX_CENTS,true,invoice)));
        assertFalse(formal(confirmed("procurement",1,MAX_CENTS,false,item("voucher","凭证",1,8)))
            .match("procurement",1).confirmed());
    }
    @Test void rejectInvalidMatrix() {
        for(var bad:List.of(item("invoice","发票",1,2),item("receipt","发票",1,2),item("X","票",1,2),
                item("ticket","票",8,8),item("ticket","票",2,1),item("ticket","票",-1,1),
                item("ticket","票",0,0),item("ticket","票",0,9),item("ticket","票",0.0,1)))
            assertThrows(OfficeError.class,()->parse(band("travel",1,MAX_CENTS,invoice,bad)));
        assertThrows(OfficeError.class,()->parse(band("travel",1,MAX_CENTS,item("invoice","同码异名",1,2))));
        assertThrows(OfficeError.class,()->parse(band("travel",1,MAX_CENTS,item("optional","全部选交",0,8))));
    }
    @Test void perAttachmentLabelsRequiredTogether() {
        var form=new ClaimsApi.Submission("test-012345678","travel",100,"事由","说明",List.of(1L,2L),null);
        var old=ClaimsApi.LabeledSubmission.parse(form,Map.of());
        assertEquals(List.of("voucher","voucher"),old.materialCodes());
        assertEquals(1,old.ruleVersion());
        assertThrows(OfficeError.class,()->ClaimsApi.LabeledSubmission.parse(form,Map.of("ruleVersion",1)));
        for(var codes:List.of(List.of("invoice"),List.of("invoice",42),List.of("invoice","")))
            assertThrows(OfficeError.class,()->ClaimsApi.LabeledSubmission.parse(form,Map.of("ruleVersion",2,"materialCodes",codes)));
    }
    @Test void notificationTextReflectsTaskAndDoesNotIncludeOpinions() {
        var pending=NoticeService.message(1,2,"BX-TEST",2,"pending",2,"now",false,false);
        assertTrue(pending.body().contains("第 2 版"));
        assertTrue(pending.body().contains("财务人员"));
        var handled=NoticeService.message(1,2,"BX-TEST",2,"pending",2,"now",true,true);
        assertTrue(handled.title().contains("已处理"));
        assertTrue(NoticeService.message(1,2,"BX-TEST",2,"progress",3,"now",false,false).body().contains("校领导"));
        assertTrue(NoticeService.message(1,2,"BX-TEST",2,"archived",4,"now",false,false).title().contains("归档"));
    }
}
