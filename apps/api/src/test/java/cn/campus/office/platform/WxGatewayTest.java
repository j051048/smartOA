package cn.campus.office.platform;

import static org.junit.jupiter.api.Assertions.*;
import java.io.IOException;
import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;
import tools.jackson.databind.*;
import cn.campus.office.platform.WxGateway.Outcome;

class WxGatewayTest {
    private final ObjectMapper json=new ObjectMapper();
    private MockEnvironment configured() {
        return new MockEnvironment().withProperty("CAMPUS_WECHAT_APP_ID","wx0000000000000000")
            .withProperty("CAMPUS_WECHAT_SECRET","test_configuration_only")
            .withProperty("CAMPUS_WECHAT_TODO_TEMPLATE","test_todo_1");
    }

    @Test void failClosed() {
        var disabled=new WxGateway(json,new MockEnvironment());
        assertFalse(disabled.enabled());
        assertEquals(503,assertThrows(OfficeError.class,()->disabled.exchange("unused")).status);
        assertTrue(disabled.config().templates().isEmpty());
        for(var bad:List.of(configured().withProperty("CAMPUS_WECHAT_TODO_TITLE","thing2"),
            configured().withProperty("CAMPUS_WECHAT_TODO_TIME","detail1"),
            configured().withProperty("CAMPUS_WECHAT_PROGRESS_TEMPLATE","test_todo_1"),
            configured().withProperty("CAMPUS_WECHAT_STATE","invalid"))) {
            assertTrue(new WxGateway(json,bad).config().templates().isEmpty());
        }
    }

    @Test void checkRecipientAfterTokenFetch() {
        var gateway=new WxGateway(json,configured()) {
            int calls;
            @Override JsonNode call(String path,Object body) {
                assertEquals("/cgi-bin/stable_token",path);
                calls++;
                return json.valueToTree(Map.of("access_token","test","expires_in",7200));
            }
        };
        for(int i=0;i<2;i++) {
            var result=gateway.send(()->null,"todo",1,"标题","待办",Instant.EPOCH);
            assertEquals(Outcome.STOPPED,result.outcome());
        }
        assertEquals(1,gateway.calls);
    }

    @Test void distinguishRejectionFromAmbiguousResponse() {
        var gateway=new WxGateway(json,configured()) {
            final Queue<JsonNode> outcomes=new ArrayDeque<>(List.of(json.valueToTree(Map.of("errcode",-1)),
                json.valueToTree(Map.of("errcode",47003)),json.valueToTree(Map.of("errcode",43101)),
                json.valueToTree(Map.of("errmsg","invalid"))));
            @Override JsonNode call(String path,Object body) throws IOException {
                if(path.endsWith("/stable_token")) return json.valueToTree(Map.of("access_token","test","expires_in",7200));
                if(outcomes.isEmpty()) throw new IOException();
                return outcomes.remove();
            }
        };
        for(var status:List.of(Outcome.RETRY,Outcome.FAILED,Outcome.DENIED,Outcome.UNKNOWN,Outcome.UNKNOWN)) {
            assertEquals(status,gateway.send(()->"test","todo",1,"标题","待办",Instant.EPOCH).outcome());
        }
    }
}
