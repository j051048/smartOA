package cn.campus.office.risk;

import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

class ReceiptPreviewTest {
    private final ObjectMapper mapper=new ObjectMapper();

    @Test void acceptsOnlyServiceAliasesAndLoopback() {
        for(String host:List.of("smartoa-risk","risk","localhost","127.0.0.1"))
            assertEquals("http://"+host+":8081/v1/receipt-preview",ReceiptPreview.endpoint(host,8081).toString());
        for(String host:List.of("","-bad","127.0.0.2","192.0.2.2","external.invalid","https://risk","a/b","a:8081","a@risk"))
            assertThrows(IllegalArgumentException.class,()->ReceiptPreview.endpoint(host,8081));
        assertThrows(IllegalArgumentException.class,()->ReceiptPreview.endpoint("risk",65536));
    }

    @Test void healthRequiresManualReviewAndValidJson() {
        var expected="{\"status\":\"ok\",\"mode\":\"manual_review\"}";
        assertTrue(ReceiptPreview.validHealth(mapper,expected.getBytes(StandardCharsets.UTF_8)));
        for(String invalid:List.of("{\"status\":\"ok\"}","null","invalid data"))
            assertFalse(ReceiptPreview.validHealth(mapper,invalid.getBytes(StandardCharsets.UTF_8)));
    }
}
