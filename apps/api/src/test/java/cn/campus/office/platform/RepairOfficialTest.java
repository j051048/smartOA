package cn.campus.office.platform;

import java.io.IOException;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;
import tools.jackson.databind.*;
import cn.campus.office.platform.WxGateway.Outcome;
import static org.junit.jupiter.api.Assertions.*;

class RepairOfficialTest {
    private final ObjectMapper json=new ObjectMapper();
    private MockEnvironment config() {
        return new MockEnvironment().withProperty("CAMPUS_WECHAT_APP_ID","wx0000000000000000")
            .withProperty("CAMPUS_OFFICIAL_APP_ID","wx1111111111111111")
            .withProperty("CAMPUS_OFFICIAL_SECRET","test_credential_not_real")
            .withProperty("CAMPUS_OFFICIAL_TEMPLATE","test_service")
            .withProperty("CAMPUS_OFFICIAL_CALLBACK","https://campus.invalid"+RepairOfficialGateway.CALLBACK);
    }

    @Test void stampAuthorizationWithOfficialIdAndFixedCallbackOnly() {
        var gateway=new RepairOfficialGateway(json,config());
        var url=gateway.authorize("a".repeat(64));
        assertTrue(url.startsWith("https://open.weixin.qq.com/connect/oauth2/authorize?appid=wx1111111111111111&"));
        assertTrue(url.contains("redirect_uri=https%3A%2F%2Fcampus.invalid%2Fapi%2Fv1%2Fauth%2Frepair-official%2Fcallback"));
        assertTrue(url.endsWith("scope=snsapi_base&state="+"a".repeat(64)+"#wechat_redirect"));
        assertFalse(url.contains("test_credential"));
        assertFalse(url.contains("wx0000"));
        assertEquals(400,assertThrows(OfficeError.class,()->gateway.exchange("bad?code")).status);
    }

    @Test void rejectWrongChannelMissingTemplateAndUnsafeCallback() {
        for(var env:List.of(new MockEnvironment(),
            config().withProperty("CAMPUS_OFFICIAL_APP_ID","wx0000000000000000"),
            config().withProperty("CAMPUS_OFFICIAL_TEMPLATE",""),
            config().withProperty("CAMPUS_OFFICIAL_TITLE","time1"),
            config().withProperty("CAMPUS_OFFICIAL_TIME","thing2"),
            config().withProperty("CAMPUS_OFFICIAL_CALLBACK","http://campus.invalid"+RepairOfficialGateway.CALLBACK),
            config().withProperty("CAMPUS_OFFICIAL_CALLBACK","https://campus.invalid/not-the-callback"),
            config().withProperty("CAMPUS_OFFICIAL_CALLBACK","https://campus.invalid@evil.invalid"+RepairOfficialGateway.CALLBACK),
            config().withProperty("CAMPUS_OFFICIAL_CALLBACK","https://campus.invalid"+RepairOfficialGateway.CALLBACK+"?ticket=bad"))) {
            var gateway=new RepairOfficialGateway(json,env);
            assertFalse(gateway.enabled());
            assertEquals(503,assertThrows(OfficeError.class,()->gateway.authorize("unused")).status);
            assertEquals(Outcome.STOPPED,gateway.send(()->fail("no lookup"),1,2,"模拟",Instant.EPOCH).outcome());
        }
    }

    @Test void callbackCannotCacheOrReflectOAuthCredentials() {
        for(int status:List.of(200,400,503)) {
            var page=RepairOfficialApi.page(status,status==200?"00123456":null);
            assertEquals(status,page.getStatusCode().value());
            assertTrue(page.getHeaders().getCacheControl().contains("no-store"));
            assertEquals("no-referrer",page.getHeaders().getFirst("Referrer-Policy"));
            assertTrue(page.getHeaders().getFirst("Content-Security-Policy").contains("default-src 'none'"));
            assertEquals(status==200,page.getBody().contains("<strong>00123456</strong>"));
            assertFalse(page.getBody().contains("<script"));
        }
    }

    @Test void boundedRetriesAndSafeFailures() {
        assertEquals("retry",RepairOfficial.state(Outcome.RETRY,0));
        assertEquals("retry",RepairOfficial.state(Outcome.RETRY,1));
        assertEquals("failed",RepairOfficial.state(Outcome.RETRY,2));
        var states=Map.of(Outcome.SENT,"sent",Outcome.FAILED,"failed",Outcome.DENIED,"denied",
            Outcome.STOPPED,"skipped",Outcome.UNKNOWN,"unknown");
        states.forEach((outcome,state)->{
            assertEquals(state,RepairOfficial.state(outcome,0));
            assertFalse(RepairOfficial.reason(state,"sensitive provider text").contains("sensitive"));
        });
        assertEquals("none",RepairOfficial.Delivery.none().state());
    }

    @Test void unfollowedAndUncertainOutcomesAreNeverRetried() {
        var transport=new WxGateway(json,config()) {
            int attempts;
            @Override JsonNode call(String path,Object body) throws IOException {
                if(path.endsWith("/stable_token")) return json.valueToTree(Map.of("access_token","fake","expires_in",7200));
                assertTrue(path.startsWith("/cgi-bin/message/template/send?"));
                if(attempts++>0) throw new IOException();
                return json.valueToTree(Map.of("errcode",43004));
            }
        };
        assertEquals(Outcome.DENIED,transport.deliver(()->"a",true,s->Map.of()).outcome());
        assertEquals(Outcome.UNKNOWN,transport.deliver(()->"a",true,s->Map.of()).outcome());
        assertEquals(Outcome.STOPPED,transport.deliver(()->null,true,s->fail("revoked")).outcome());
        assertEquals(2,transport.attempts);
    }
}
