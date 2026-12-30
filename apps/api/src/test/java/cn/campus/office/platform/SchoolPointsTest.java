package cn.campus.office.platform;

import java.math.BigDecimal;
import java.time.YearMonth;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.jdbc.core.JdbcTemplate;
import static org.junit.jupiter.api.Assertions.*;

class SchoolPointsTest {
    private static final YearMonth NOW=YearMonth.of(2026,12);
    private static Map<String,Object> command(String action,int version,int amount) {
        var data=new HashMap<String,Object>();
        data.put("requestId","point-test-00001");
        data.put("month",NOW.toString());
        data.put("reason","测试本月模拟额度");
        data.put("action",action);
        data.put("version",version);
        data.put("amount",amount);
        if("plan".equals(action))data.putAll(Map.of("inputPrice",5,"outputPrice",15,"guide",1,
            "invoice",1,"receipt",2,"contract",3));
        return data;
    }
    private static SchoolPoints.Command parse(String action,int version,int amount) {
        return SchoolPoints.Command.parse(command(action,version,amount),NOW);
    }

    @Test void oneMonthOnlyAndRevisionCheckBeforeIncrement() {
        var empty=SchoolPoints.Revision.EMPTY;
        assertThrows(OfficeError.class,()->empty.next(parse("add",0,2)));
        var plan=empty.next(parse("plan",0,1000));
        assertEquals(1,plan.version());
        var add=parse("add",1,20);
        var expanded=plan.next(add);
        assertEquals(20,expanded.extra());
        assertEquals(plan.prices(),expanded.prices());
        assertThrows(OfficeError.class,()->expanded.next(add));
        var next=command("plan",2,400);
        next.put("guide",3);
        var changed=expanded.next(SchoolPoints.Command.parse(next,NOW));
        assertEquals(20,changed.extra());
        assertEquals(400,changed.base());
        assertEquals(1,plan.prices().guide());
        assertEquals(3,changed.prices().guide());
        assertThrows(OfficeError.class,()->SchoolPoints.Command.parse(next,NOW.plusMonths(1)));
    }

    @Test void exactMicroUnitsCanExceedJavascriptSafeIntegerWithoutRounding() {
        assertEquals("8.75",PointUsage.points(BigDecimal.valueOf(1_000_000L*5+250_000L*15)));
        assertEquals("0.000001",PointUsage.points(BigDecimal.ONE));
        assertEquals("10000000000.000001",PointUsage.points(new BigDecimal("10000000000000001")));
        var a=PointUsage.summarize(10,4,2,1,1,100,1,BigDecimal.valueOf(9_000_001),BigDecimal.valueOf(1_000_000),
            BigDecimal.valueOf(9_000_000));
        assertEquals("0",a.available());
        assertEquals("0.000001",a.overage());
        assertEquals("0.000001",a.modelPoints());
        assertEquals("9",a.agentPoints());
        var b=PointUsage.summarize(10,4,2,0,2,100,1,BigDecimal.valueOf(9_000_001),BigDecimal.ZERO,BigDecimal.valueOf(9_000_000));
        assertEquals("0.999999",b.available());
        assertEquals("0",b.overage());
    }

    @Test void noCoercionOrExtraInputs() {
        for(String k:List.of("inputPrice","outputPrice","invoice","receipt","contract","guide","amount","version")){
            for(Object value:List.of("1",1.0,-1,false,Long.MAX_VALUE)){
                var body=command("plan",0,300);
                body.put(k,value);
                assertThrows(OfficeError.class,()->SchoolPoints.Command.parse(body,NOW));
            }
        }
        assertThrows(OfficeError.class,()->parse("plan",0,0));
        assertThrows(OfficeError.class,()->parse("add",0,100000001));
        var extra=command("add",1,2);
        extra.put("invoice",1);
        assertThrows(OfficeError.class,()->SchoolPoints.Command.parse(extra,NOW));
        var blank=command("plan",0,300);
        blank.put("reason"," ");
        assertThrows(OfficeError.class,()->SchoolPoints.Command.parse(blank,NOW));
    }

    @Test void historyScopeAndPaginationAreBounded() {
        var previous=PointUsage.Query.parse(Map.of("month","2026-11","userId","100","unitId","24","page","9","group","event"),NOW);
        assertEquals(NOW.minusMonths(1),previous.month());
        assertEquals(9,previous.page());
        assertEquals(100L,previous.user());
        assertEquals(24L,previous.unit());
        assertEquals(NOW,PointUsage.Query.parse(Map.of(),NOW).month());
        for(String month:List.of("2019-12","2027-01","2026-13","2026-1","2026-12-01"))
            assertThrows(OfficeError.class,()->SchoolPoints.month(month,NOW));
        for(var params:List.of(Map.of("group","other"),Map.of("userId","0"),Map.of("page","-1"),
                Map.of("unitId","1 OR 1=1"),Map.of("school","2"),Map.of("keyword","a".repeat(65))))
            assertThrows(OfficeError.class,()->PointUsage.Query.parse(params,NOW));
    }

    @Test void rootOnlyEvenWhenAnotherRoleMaySeeExistingUsageReport() {
        for(String role:List.of("administrator","teacher","finance","vendor","school_leader")){
            assertThrows(OfficeError.class,()->SchoolPoints.requireRoot(new OfficeStore.Account(1,"a","b",1,"c",List.of(role),true)));
        }
        for(boolean active:List.of(true,false)){
            assertThrows(OfficeError.class,()->SchoolPoints.requireRoot(
                new OfficeStore.Account(1,"a","b",1,"c",List.of("super_admin","teacher"),active)));
        }
        assertThrows(OfficeError.class,()->SchoolPoints.requireRoot(new OfficeStore.Account(1,"a","b",1,"c",List.of("super_admin"),false)));
        assertDoesNotThrow(()->SchoolPoints.requireRoot(new OfficeStore.Account(1,"a","b",1,"c",List.of("super_admin"),true)));
    }

    @Test void simulationFailureDoesNotInterruptExistingAdmissions() {
        var db=new JdbcTemplate(){
            boolean licensed;
            @Override public <T> T queryForObject(String sql,Class<T> type,Object... args) {
                return type.cast(licensed);
            }
            @Override public int update(String sql,Object... args) { throw new DataAccessResourceFailureException("offline fixture"); }
        };
        assertDoesNotThrow(()->SchoolPoints.record(db,"agent",5,NOW.atDay(1),2,"guide","",0));
        db.licensed=true;
        assertThrows(DataAccessResourceFailureException.class,
            ()->SchoolPoints.record(db,"agent",5,NOW.atDay(1),2,"guide","",0));
    }
}
