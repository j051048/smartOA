package cn.campus.office.ai;

import java.net.http.HttpRequest;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.support.DefaultListableBeanFactory;
import org.springframework.mock.env.MockEnvironment;
import tools.jackson.databind.json.JsonMapper;

import static cn.campus.office.ai.CampusAiGateway.Status.*;
import static cn.campus.office.ai.CampusAiProvider.*;
import static org.junit.jupiter.api.Assertions.*;

class CompanyAdviceTest {
    private static final String KEY = "sk_oa_"+"x".repeat(43);
    private static final String URL = "https://service.invalid/gateway/v1";
    private static final Request INVOICE = new Request(Task.INVOICE,Map.of(Field.AMOUNT,Fact.CONFLICT),
            Map.of(Field.AMOUNT,List.of("invoice_amount_mismatch")));
    private static final CampusAiGateway.Charge CHARGE =
            new CampusAiGateway.Charge("school_test","2026-12","PLAN-001",9007199254740993L,"voucher",5,15);
    private static final String RECEIPT = """
        {"requestId":"9007199254740993","schoolCode":"school_test","month":"2026-12","serial":"PLAN-001",
         "scene":"voucher","inputTokens":100,"outputTokens":10,"settled":"0.00065","advice":{"AMOUNT":"VERIFY_AMOUNT"}}
        """;
    private static MockEnvironment school() {
        var env=new MockEnvironment().withProperty("CAMPUS_AI_ENABLED","1")
                .withProperty("CAMPUS_SCHOOL_CODE","school_test")
                .withProperty("CAMPUS_AI_BASE_URL","https://old.invalid/v1")
                .withProperty("CAMPUS_AI_API_KEY","DEMO_ONLY")
                .withProperty("CAMPUS_AI_CHAT_MODEL","old-model")
                .withProperty("CAMPUS_AI_A_BASE_URL","https://another.invalid/v1")
                .withProperty("CAMPUS_AI_A_API_KEY","DEMO_ONLY")
                .withProperty("CAMPUS_AI_A_CHAT_MODEL","another-model")
                .withProperty("CAMPUS_COMPANY_AI_URL",URL+"/").withProperty("CAMPUS_COMPANY_AI_KEY",KEY);
        env.setActiveProfiles("local","school");
        return env;
    }
    private static CampusAiGateway gateway(MockEnvironment env,OpenAiCampusProvider.Transport transport) {
        var factory=new DefaultListableBeanFactory();
        factory.registerSingleton("transport",new OpenAiCampusProvider(env,transport,System::nanoTime));
        return new CampusAiGateway(env,factory.getBeanProvider(CampusAiProvider.class));
    }
    private static OpenAiCampusProvider.Reply response(int code,String receipt) {
        return new OpenAiCampusProvider.Reply(code,"identity","application/json",receipt.getBytes(StandardCharsets.UTF_8));
    }

    @Test void timeoutReplayUsesOriginalSchoolJobAndOnlyProjectedEvidence() {
        var calls=new CopyOnWriteArrayList<HttpRequest>();
        var gateway=gateway(school(),req->{
            calls.add(req);
            if(calls.size()==1) throw new HttpTimeoutException("lost response");
            return response(200,RECEIPT);
        });
        assertEquals(TIMEOUT,gateway.suggest(CHARGE,INVOICE).status());
        assertEquals(new CampusAiGateway.Result(OK,Map.of(Field.AMOUNT,Advice.VERIFY_AMOUNT),100,10),
                gateway.suggest(CHARGE,INVOICE));
        assertEquals(2,calls.size());
        for(var req:calls) {
            assertEquals("POST",req.method());
            assertEquals(URL+"/advice",req.uri().toString());
            assertEquals(List.of("Bearer "+KEY),req.headers().allValues("Authorization"));
            var json=new JsonMapper();
            assertEquals(json.readTree("""
                {"scene":"voucher","requestId":"9007199254740993","schoolCode":"school_test","month":"2026-12",
                 "serial":"PLAN-001","evidence":{"task":"INVOICE","facts":{"AMOUNT":"CONFLICT"},
                 "signals":{"AMOUNT":["invoice_amount_mismatch"]}}}
                """),json.readTree(OfflineAdvicePilot.body(req)));
        }
    }
    @Test void schoolHasNoDirectVendorPathAndRequiresValidSchoolCredentials() {
        var sent=new AtomicInteger();
        OpenAiCampusProvider.Transport transport=req->{sent.incrementAndGet();return response(200,RECEIPT);};
        var gateway=gateway(school(),transport);
        assertTrue(gateway.companyManaged());
        assertEquals(List.of("company"),gateway.models("default"));
        assertTrue(gateway.models("a").isEmpty());
        assertEquals(DISABLED,gateway.suggest(INVOICE).status());
        assertEquals(DISABLED,gateway.suggest("a","another-model",INVOICE).status());
        assertEquals(DISABLED,gateway.probe("default","company").status());
        assertEquals(INVALID,gateway.suggest(CHARGE,new Request(Task.CONTRACT,INVOICE.facts())).status());
        assertEquals(INVALID,gateway.suggest(CHARGE,new Request(Task.INVOICE,INVOICE.facts(),
                Map.of(Field.AMOUNT,List.of("unknown_code")))).status());
        var wrongSchool=school().withProperty("CAMPUS_SCHOOL_CODE","school_other");
        assertEquals(INVALID,gateway(wrongSchool,transport).suggest(CHARGE,INVOICE).status());
        for(var bad:List.of("http://x.invalid/gateway/v1","https://x.invalid/v1","https://name@x.invalid/gateway/v1",
                URL+"?query",URL+"#fragment",URL+"/chat/completions")){
            var invalid=gateway(school().withProperty("CAMPUS_COMPANY_AI_URL",bad),transport);
            assertFalse(invalid.available());
            assertEquals("rule",invalid.suggest(CHARGE,INVOICE).source());
        }
        var missing=gateway(school().withProperty("CAMPUS_COMPANY_AI_KEY",""),transport);
        assertFalse(missing.available());
        assertEquals("rule",missing.suggest(CHARGE,INVOICE).source());
        assertEquals(0,sent.get());
    }
    @Test void unmatchedOrInvalidReceiptAndServiceRejectionNeverSettleSchoolPoints() {
        var zero=new CampusAiGateway.Result(INVALID,Map.of(),0,0);
        for(String invalid:List.of(RECEIPT.replace("school_test","school_other"),RECEIPT.replace("001","002"),
                RECEIPT.replace("2026-12","2026-11"),RECEIPT.replace("40993","40992"),RECEIPT.replace("voucher","contract"),
                RECEIPT.replace("0.00065","0.00066"),RECEIPT.replace("100,","0,"),RECEIPT.replace("10,","513,"),
                RECEIPT.replace("VERIFY_AMOUNT","VERIFY_SIGNATURE"),RECEIPT.replace("\"advice\":","\"provider\":\"vendor\",\"advice\":"),
                RECEIPT.replace("\"scene\":","\"scene\":\"x\",\"scene\":"))){
            assertEquals(zero,gateway(school(),r->response(200,invalid)).suggest(CHARGE,INVOICE),invalid);
        }
        for(int status:List.of(302,401,402,403,409,429,503)){
            var result=gateway(school(),r->response(status,RECEIPT)).suggest(CHARGE,INVOICE);
            assertEquals("rule",result.source());
            assertEquals(0,result.inputTokens()+result.outputTokens());
        }
        assertEquals("0",new CampusAiGateway.Charge("school_test","2026-12","PLAN-001",1,"voucher",0,0).points(1,1));
        assertEquals("16896",new CampusAiGateway.Charge("school_test","2026-12","PLAN-001",1,"voucher",1000000,1000000)
                .points(16384,512));
    }
}
