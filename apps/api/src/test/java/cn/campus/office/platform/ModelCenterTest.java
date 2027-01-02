package cn.campus.office.platform;

import java.math.BigDecimal;
import java.time.YearMonth;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class ModelCenterTest {
    @Test void companyPointLogUsesTheOriginalPeriodAndExactMillionths() {
        var period=YearMonth.of(2027,1).atDay(1);
        var held=BigDecimal.valueOf(54272);
        var spent=ModelReport.charge(period,1,"success",3,10,held,BigDecimal.valueOf(2247),BigDecimal.ZERO);
        assertEquals("2027-01",spent.month());
        assertEquals("0.054272",spent.held());
        assertEquals("0.002247",spent.settled());
        assertEquals("0.052025",spent.released());
        assertEquals("0",spent.reserved());
        var open=ModelReport.charge(period,1,"running",3,10,held,BigDecimal.ZERO,held);
        assertEquals("0",open.released());
        assertEquals("0.054272",open.reserved());
        var failed=ModelReport.charge(period,1,"released",3,10,held,BigDecimal.ZERO,BigDecimal.ZERO);
        assertEquals("0.054272",failed.released());
        assertNull(ModelReport.charge(null,0,null,0,0,null,null,null));
    }
    @Test void exactCostFromRatesAndBudgetEdge() {
        var p=new ModelSettings.Provider("default","合成","fixture",true,120,360);
        assertEquals("0.000204",ModelMeter.yuan(BigDecimal.valueOf(ModelMeter.cost(p,137,11))));
        assertEquals("0.00000001",ModelMeter.yuan(BigDecimal.ONE));
        assertEquals("0",ModelMeter.yuan(BigDecimal.ZERO));
        assertThrows(IllegalArgumentException.class,()->ModelMeter.cost(p,16385,1));
        assertThrows(IllegalArgumentException.class,()->ModelMeter.cost(p,1,513));
        var meter=new ModelMeter.Balance(BigDecimal.valueOf(600000),BigDecimal.valueOf(399999));
        assertTrue(meter.accepts(1L,1));
        assertFalse(meter.accepts(1L,2));
        assertFalse(meter.accepts(0L,0));
        assertTrue(meter.accepts(null,100000000L));
    }
    @Test void noFloatingMoneyOrUnknownReportScopes() {
        for(Object n:List.of(0.01,"10",true,-1,100000001L)) assertThrows(OfficeError.class,()->ModelSettings.integer(n));
        assertEquals(100000000,ModelSettings.integer(100000000));
        assertEquals(YearMonth.of(2028,2),ModelReport.month("2028-02"));
        for(String month:List.of("2026-00","2026-13","2026-1","0000-01","2026-01-01"))
            assertThrows(OfficeError.class,()->ModelReport.month(month));
    }
    @Test void onlyCurrentSchoolSuperAdminCanManageConnections() {
        for(String role:List.of("administrator","finance","teacher","school_leader","vendor"))
            assertThrows(OfficeError.class,()->ModelSettings.requireAdmin(new OfficeStore.Account(1,"a","b",1,"u",List.of(role),true)));
        assertThrows(OfficeError.class,()->ModelSettings.requireAdmin(new OfficeStore.Account(1,"a","b",1,"u",List.of("super_admin"),false)));
    }
    @Test void newInstallationNeedsAnExplicitPublishedRoute() {
        var safe=ModelSettings.initial(false,List.of("fixture"));
        var defaultProvider=safe.policy().providers().getFirst();
        assertFalse(defaultProvider.enabled());
        assertEquals("fixture",defaultProvider.model());
        assertEquals(0,defaultProvider.inputPrice());
        assertEquals(0,defaultProvider.outputPrice());
        assertTrue(safe.policy().routes().stream().noneMatch(ModelSettings.Route::enabled));
        assertNull(ModelSettings.routable(safe.policy(),"guide"));
        assertNull(ModelSettings.routable(ModelSettings.initial(false,List.of()).policy(),"guide"));

        var published=new ModelSettings.Policy(null,
            List.of(new ModelSettings.Provider("default","授权线路","fixture",true,120,360)),
            ModelSettings.SCENES.stream().map(s->new ModelSettings.Route(s,"default",true)).toList());
        assertNotNull(ModelSettings.routable(published,"guide"));
        assertTrue(ModelSettings.changes(new LinkedHashMap<>(),published).isEmpty(),
            "the first explicit publication has no legacy route to protect");
        assertEquals("0.000204",ModelMeter.yuan(BigDecimal.valueOf(ModelMeter.cost(published.providers().getFirst(),137,11))));
    }
    @Test void legacyUpgradeMustOptInToEnabledDefaults() {
        var legacy=ModelSettings.initial(true,List.of("fixture"));
        assertTrue(legacy.policy().providers().getFirst().enabled());
        assertTrue(legacy.policy().routes().stream().allMatch(ModelSettings.Route::enabled));
        assertNotNull(ModelSettings.routable(legacy.policy(),"guide"));
    }
}
