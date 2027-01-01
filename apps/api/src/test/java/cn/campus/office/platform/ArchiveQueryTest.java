package cn.campus.office.platform;

import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class ArchiveQueryTest {
    @Test void localFilterIncludesTheWholeEndDayAndPreservesLiterals() {
        var f=ArchiveQuery.Filter.parse(new Fields(Map.of("start","2028-02-29","end","2028-02-29",
            "category","travel","keyword","  100%_甲  ")),123);
        assertEquals(Instant.parse("2028-02-28T16:00:00Z"),f.start().toInstant());
        assertEquals(Instant.parse("2028-02-29T16:00:00Z"),f.until().toInstant());
        assertEquals("travel",f.category());
        assertEquals("100%_甲",f.keyword());
        assertEquals(123,f.snapshot());
    }
    @Test void invalidSearchAndPagingFailBeforeAnyRead() {
        var actor=PilotTest.person(9,1,"finance");
        for(var input:List.of(Map.of("page","-1"),Map.of("size","0"),Map.of("size","101"),
                Map.of("page","2147483648"),Map.of("snapshot","253402272000000"),
                Map.of("keyword","甲".repeat(121)),Map.of("terms","乙","keyword","甲"),
                Map.of("start","2027-02-29"),Map.of("end","2026-01-01","start","2026-01-02"),
                Map.of("category","unknown"),Map.of("uid","9"),Map.of("state","in_review"),
                Map.of("scope","processed","terms","甲"),Map.of("scope","processed","state","pending"),
                Map.of("scope","mine"))) {
            assertEquals(400,assertThrows(OfficeError.class,()->ArchiveQuery.read(null,actor,input)).status);
        }
    }
    @Test void onlyReviewersCanOpenProcessedHistory() {
        var f=ArchiveQuery.Filter.parse(new Fields(Map.of("scope","processed","state","rejected")),15);
        assertTrue(f.processed());
        assertEquals("rejected",f.state());
        assertEquals(403,assertThrows(OfficeError.class,()->ArchiveQuery.read(null,
                PilotTest.person(9,1,"teacher"),Map.of("scope","processed"))).status);
    }

    @Test void processedJumpReadsTheSameSliceFromTheNearestEnd() {
        assertEquals(new ArchiveQuery.Window(0,50,true),ArchiveQuery.Window.nearest(99_950,50,100_000));
        assertEquals(new ArchiveQuery.Window(0,3,true),ArchiveQuery.Window.nearest(100_000,50,100_003));
        assertEquals(new ArchiveQuery.Window(3,50,true),ArchiveQuery.Window.nearest(99_950,50,100_003));
        assertEquals(new ArchiveQuery.Window(50,50,false),ArchiveQuery.Window.nearest(50,50,150));
        for(int count=0;count<=200;count++) {
            for(int size:List.of(1,12,20,50,100)) {
                for(int offset=0;offset<=count;offset+=size) {
                    var window=ArchiveQuery.Window.nearest(offset,size,count);
                    assertEquals(Math.min(size,count-offset),window.limit());
                    assertTrue(window.offset()>=0 && window.offset()<=offset);
                    long first=window.oldestFirst()?count-window.offset()-window.limit():window.offset();
                    assertEquals(offset,first);
                }
            }
        }
    }

    @Test void invalidProcessedPagingFailsBeforeCheckingHandoverHistory() {
        var finance=PilotTest.person(9,1,"finance");
        for(var args:List.of(Map.of("scope","processed","size","0"),
                Map.of("scope","processed","snapshot","10","afterId","11","page","2"),
                Map.of("scope","processed","snapshot","10","afterId","9","page","1"),
                Map.of("scope","processed","afterId","9","page","2"))) {
            assertEquals(400,assertThrows(OfficeError.class,()->ArchiveQuery.read(null,finance,args)).status);
        }
    }

    @Test void administrativeAndOutsideAccountsCannotReadArchiveSummaries() {
        for(String role:List.of("super_admin","administrator","repairer","vendor")){
            var actor=PilotTest.person(9,1,role,"finance");
            assertEquals(403,assertThrows(OfficeError.class,()->ArchiveQuery.read(null,actor,Map.of())).status);
        }
    }
}
