package cn.campus.office.platform;

import java.time.Instant;
import java.time.YearMonth;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class SchoolServiceTest {
    static final String UUID4="e4cbee9d-9e7b-4627-9380-5d261b512086";
    static Map<String,Object> post(String action,Object... pairs) {
        var body=new HashMap<String,Object>(Map.of("requestId",UUID4,"action",action));
        for(int i=0;i<pairs.length;i+=2) body.put((String)pairs[i],pairs[i+1]);
        return body;
    }

    @Test void dedicatedEndpointHasNoAuthorityOverridesOrRedirectPath() {
        assertEquals("https://127.0.0.1:18487/service/v1/school",
            SchoolServiceApi.endpoint("https://127.0.0.1:18487/service/v1/").toString());
        for(String url:List.of("http://a/service/v1","https://a/gateway/v1","https://usr@a/service/v1",
            "https://a:/service/v1","https://a:0/service/v1","https://a:65537/service/v1",
            "https://a/service/v1#x","https://a/service/v1?x","https://a/service/v1/../v1"))
            assertThrows(IllegalStateException.class,()->SchoolServiceApi.endpoint(url));
    }

    @Test void requestIdPreservedAndOnlyPermittedTicketAndGrantFieldsLeaveTheSchool() {
        for(var body:List.of(post("create","priority","normal","title","刷新失败","text"," 页面未更新 "),
            post("reply","id",11,"version",4,"text","补充"),
            post("rate","id",11,"version",4,"rating",5,"comment","已解决"),
            post("approve","id",11,"note","按计划","startsAt","2027-01-01T10:00:00.000Z"),
            post("deny","id",11,"note","改期"),post("revoke","id",11,"note","暂停"))) {
            var data=SchoolServiceApi.command(body);
            assertEquals(UUID4,data.get("requestId"));
            assertEquals(body.keySet(),data.keySet());
            if(data.containsKey("id")) assertEquals(11L,data.get("id"));
            for(String key:List.of("schoolCode","points","operator","accessKey","endsAt","account","scope","minutes")) {
                body.put(key,"x");
                assertThrows(OfficeError.class,()->SchoolServiceApi.command(body));
                body.remove(key);
            }
        }
    }

    @Test void rejectsForgedOperationsAndSecrets() {
        for(var body:List.of(post("view"),post("delete"),post("rate","id",2,"version",1,"rating",6),
            post("reply","id","1","version",3,"text","hello"),
            post("approve","id",2,"note","ok","startsAt","2027-01-01 10:00:00"),
            post("approve","id",2,"note","ok"),
            post("approve","id",2,"note","ok","startsAt"," "),
            post("approve","id",2,"note","ok","startsAt","2027-02-31T11:00:00.000Z"),
            post("deny","id",1,"note"," "),post("reply","id",1,"version",1,"text","x".repeat(501)),
            post("revoke","id",1,"note","ok","requestId","not-random"),
            post("reply","id",1,"version",1,"text","sk_svc_"+"X".repeat(43)),
            post("reply","id",1,"version",1,"text","https://example.invalid/webhook/send?key=synthetic"),
            post("create","priority","normal","title","title\nchange","text","hello"),
            post("create","priority","high","title","test","text","Bearer abc")))
            assertThrows(OfficeError.class,()->SchoolServiceApi.command(body));
    }

    static SchoolPoints.ServiceBalance plan(String amount) {
        return new SchoolPoints.ServiceBalance(YearMonth.of(2027,1),22,amount);
    }
    @Test void onlyLicensedCurrentBalanceLeavesAndThresholdIsExact() {
        var now=Instant.parse("2027-01-01T12:30:00Z");
        assertNull(SchoolServiceApi.balance(null,now));
        assertFalse(SchoolServiceApi.balance(plan("2.200001"),now).low());
        var low=SchoolServiceApi.balance(plan("2.2"),now);
        assertTrue(low.low());
        assertEquals(Map.of("month","2027-01","quota","22","available","2.2","observedAt","2027-01-01T12:30:00.000Z"),low.summary());
    }

    @Test void scheduledBalanceSendsOnlySummaryAndSkipsMonthRollover() {
        var before=Instant.parse("2027-01-31T15:59:59Z");
        var local=SchoolServiceApi.balance(plan("0"),before);
        assertTrue(local.low());
        var messages=new ArrayList<Map<String,Object>>();
        SchoolServiceApi.report(local,data->{messages.add(data);return new SchoolServiceApi.Ack(true,1);});
        assertEquals(List.of(Map.of("action","balance","points",local.summary())),messages);
        SchoolServiceApi.report(SchoolServiceApi.balance(plan("0"),before.plusSeconds(1)),data->fail());
        SchoolServiceApi.report(null,data->fail());
        assertThrows(OfficeError.class,()->SchoolServiceApi.report(local,data->new SchoolServiceApi.Ack(false,1)));
        assertThrows(OfficeError.class,()->SchoolServiceApi.command(post("balance","points",local.summary())));
    }
}
