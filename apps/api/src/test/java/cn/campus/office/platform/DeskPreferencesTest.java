package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class DeskPreferencesTest {
    @Test void rejectForeignIdentityAndInvalidShortcuts() {
        var valid=Map.<String,Object>of("keys",List.of("claim","scan"),"revision",0,"view","all");
        assertEquals(List.of("claim","scan"),DeskPreferencesApi.parse(valid).keys());
        assertThrows(OfficeError.class,()->DeskPreferencesApi.parse(Map.of("userId",1,"keys",List.of(),"revision",1)));
        for(var invalid:List.of(List.of("scan","scan"),List.of("a,b"),List.of(1),Collections.nCopies(9,"claim")))
            assertThrows(OfficeError.class,()->DeskPreferencesApi.parse(Map.of("view","all","keys",invalid,"revision",1)));
    }
    @Test void todoOrderOnlyAcceptsOneKnownValue() {
        for(var valid:List.of("smart","time"))
            assertEquals(List.of(valid),DeskPreferencesApi.parse(Map.of("view","todo_order","keys",List.of(valid),"revision",0)).keys());
        for(var invalid:List.of(List.of(),List.of("time","smart"),List.of("claim"),List.of("Time"),List.of(1)))
            assertThrows(OfficeError.class,()->DeskPreferencesApi.parse(Map.of("view"," todo_order ","keys",invalid,"revision",1)));
    }
    @Test void exactCodesAndCursorValidation() {
        assertEquals("DA-AABBC0123456",ArchiveQuery.exactNumber("da-aAbBc0123456"));
        assertEquals("DA-L00000000001",ArchiveQuery.exactNumber("da-l00000000001"));
        assertEquals("",ArchiveQuery.exactNumber("BX-123"));
        var finance=PilotTest.person(9,1,"finance");
        for(var args:List.of(Map.of("page","2","afterId","1"),Map.of("afterId","7","afterTime","8","page","2","snapshot","6"),
                Map.of("afterId","7","afterTime","8","page","2","snapshot","9","scope","processed")))
            assertEquals(400,assertThrows(OfficeError.class,()->ArchiveQuery.read(null,finance,args)).status);
    }
}
