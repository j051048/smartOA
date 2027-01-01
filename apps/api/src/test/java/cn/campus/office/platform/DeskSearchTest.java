package cn.campus.office.platform;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class DeskSearchTest {
    private static ClaimAccess.DeskClaim claim(int id,boolean approval,boolean correction) {
        return new ClaimAccess.DeskClaim(id,"BX-"+id,1,"林老师","教研处","procurement",2000,
            "实验用品",correction?"rejected":"in_review",2,"2026-12-11T00:00:00Z",approval,correction);
    }
    @Test void correctPreviewCounts() {
        var totals=new ClaimAccess.ClaimTotals(500,60,17,500000,3,List.of(20,450,10,20),0,0);
        var result=totals.subtract(List.of(claim(1,true,false),claim(2,false,true),claim(3,false,false)));
        assertEquals(515,result.missingTodo());
        assertEquals(59,result.missingProgress());
        assertEquals(450,result.stages().get(1));
    }
    @Test void selectiveSearchAndLocalizedKeywords() {
        var calls=new AtomicInteger();
        var query=new DeskSearch("林老师 bx-20 待补正","claim");
        query.add("food",()->{calls.incrementAndGet();return List.of();});
        var correction=claim(20,false,true);
        query.addQueue(()->List.of(correction,claim(22,true,false),claim(9,false,true)));
        assertEquals(List.of(correction),query.result().groups().get("mine"));
        assertEquals(List.of(),query.result().groups().get("pending"));
        assertEquals(0,calls.get());
        assertFalse(query.wantsOptional());
        assertThrows(OfficeError.class,()->new DeskSearch("","claim,admin"));
        assertThrows(OfficeError.class,()->new DeskSearch("X".repeat(101),"task"));
    }
    @Test void delayedSearchCannotReturnAnotherRequestsRows() {
        var first=new DeskSearch("","claim");
        first.addQueue(()->List.of(claim(1,true,false)));
        var next=new DeskSearch("","task,repair");
        next.addQueue(()->{throw new AssertionError("unexpected claim list");});
        assertTrue(next.result().groups().isEmpty());
    }
    @Test void closedHistoryIsBoundedOnlyAtHome() {
        var rows=List.of("01","09","02","08","03","04","05","06","07");
        var sample=WorkbenchApi.recent(true,rows,x->x,x->!x.equals("01"));
        assertEquals(List.of("01","09","08","06","07"),sample);
        assertSame(rows,WorkbenchApi.recent(false,rows,x->x,x->true));
    }
}
