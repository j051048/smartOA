package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import static cn.campus.office.platform.AgentCredits.*;
import static org.junit.jupiter.api.Assertions.*;

class AgentCreditsTest {
    private static OfficeStore.Account person(String... roles) {
        return new OfficeStore.Account(5,"staff","张老师",2,"教学部",List.of(roles),true);
    }
    private static Setting limit(String kind,String key,int points) { return new Setting(kind,key,key,points,true); }
    @Test void mostSpecificQuotaWinsIncludingZero() {
        var u=person("teacher","department_head");
        var rules=new ArrayList<Setting>();
        assertEquals(100,new Policy(rules).quota(u));
        rules.add(limit("school","all",180));
        assertEquals(180,new Policy(rules).quota(u));
        rules.add(limit("role","department_head",35));
        rules.add(limit("role","teacher",20));
        assertEquals(35,new Policy(rules).quota(u));
        rules.add(limit("unit","2",8));
        assertEquals(8,new Policy(rules).quota(u));
        rules.add(limit("user","5",0));
        assertEquals(0,new Policy(rules).quota(u));
    }
    @Test void monthBoundaryAndRefundStayWithOriginalMonth() {
        var december=AgentRuns.billingMonth(Instant.parse("2026-12-31T15:59:59.999Z"));
        var january=AgentRuns.billingMonth(Instant.parse("2026-12-31T16:00:00Z"));
        assertEquals(LocalDate.of(2026,12,1),december);
        assertEquals(LocalDate.of(2027,1,1),january);
        assertEquals(1,new Usage(3,12,0).wallet(december,10).balance());
        assertEquals(4,new Usage(3,12,3).wallet(december,10).balance());
        assertEquals(10,EMPTY.wallet(january,10).balance());
        assertEquals(0,new Usage(0,50,0).wallet(january,5).balance());
    }
    @Test void noAdminDocumentBypass() {
        assertTrue(allowed(person("teacher"),"invoice"));
        assertTrue(allowed(person("administrator"),"guide"));
        assertFalse(allowed(person("administrator"),"receipt"));
        assertFalse(allowed(person("super_admin","teacher"),"contract"));
        assertFalse(allowed(person("vendor"),"guide"));
        assertTrue(reports(person("school_leader")));
        assertFalse(reports(person("department_head")));
    }
    @Test void admissionBindsPriceAndPayload() {
        var body=new HashMap<String,Object>(Map.of("requestId","agent-test-202612","agent","invoice","price",1,"uploadId",21));
        var input=AgentRuns.Input.parse(body);
        assertArrayEquals(input.fingerprint(),AgentRuns.Input.parse(body).fingerprint());
        body.put("price",2);
        assertFalse(Arrays.equals(input.fingerprint(),AgentRuns.Input.parse(body).fingerprint()));
        body.put("text","不可伪造结果");
        assertThrows(OfficeError.class,()->AgentRuns.Input.parse(body));
        body.remove("text"); body.put("state","success");
        assertThrows(OfficeError.class,()->AgentRuns.Input.parse(body));
    }
    @Test void guideRequiresOneAmountAndOneClearCategory() {
        assertEquals(126050L,AgentResult.amount("采购实验用品，合计 1,260.50 元"));
        assertEquals(1200000L,AgentResult.amount("差旅1.2万元"));
        assertEquals(100L,AgentResult.amount("培训服务费１元"));
        for(String bad:List.of("差旅","维修0元","采购-1元","采购1.519元","采购1元或2元","采购1000000000元"))
            assertNull(AgentResult.amount(bad),bad);
        assertNull(AgentResult.category("差旅和采购"));
        assertEquals("repair",AgentResult.category("设备维修服务"));
        assertEquals("rental",AgentResult.category("设备租赁"));
        assertFalse(AgentResult.guide(null,"采购实验用品").error().isBlank());
    }
    @Test void pointsAreIntegerAndCapped() {
        for(Object v:List.of(-1,0,1.1,"1",10001,true))
            assertThrows(OfficeError.class,()->points(new Fields(Map.of("points",v)),1,10000));
        assertEquals(0,points(new Fields(Map.of("points",0)),0,1000000));
        assertThrows(OfficeError.class,()->AgentUsage.column("unit_id"));
    }
}
