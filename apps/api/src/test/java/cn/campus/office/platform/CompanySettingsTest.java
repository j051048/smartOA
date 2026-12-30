package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class CompanySettingsTest {
    @Test void schoolMayOnlyTogglePermittedScenesWithoutSelectingProviderOrPrices() {
        var switches=new ArrayList<Map<String,Object>>();
        for(String scene:ModelSettings.SCENES) switches.add(Map.of("scene",scene,"enabled","guide".equals(scene)));
        var input=new Fields(Map.of("routes",switches));
        var allowed=Set.of("guide");
        var active=ModelSettings.companySwitches(input,allowed);
        assertNull(active.monthlyCents());
        assertEquals(List.of(new ModelSettings.Provider("default","中合众 AI 服务","company",true,0,0)),active.providers());
        assertEquals("default",ModelSettings.routable(active,"guide").slot());
        assertNull(ModelSettings.routable(active,"contract"));
        assertNull(ModelSettings.routable(ModelSettings.companyPolicy(Map.of()),"guide"));
        assertEquals(403,assertThrows(OfficeError.class,()->ModelSettings.companySwitches(input,Set.of())).status);
        for(String property:List.of("slot","provider","monthlyCents","model","key","inputPrice","outputPrice")){
            switches.set(0,Map.of("scene","guide","enabled",true,property,"a"));
            assertThrows(OfficeError.class,()->ModelSettings.companySwitches(input,allowed));
        }
        switches.set(0,switches.get(1));
        assertThrows(OfficeError.class,()->ModelSettings.companySwitches(input,allowed));
        switches.remove(0);
        assertThrows(OfficeError.class,()->ModelSettings.companySwitches(input,allowed));
    }
}
