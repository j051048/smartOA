package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class PendingQueueTest {
    private PendingQueue.Row row(long id) {
        return new PendingQueue.Row(id,2,"采购"+id,id%2==0?"财务处":"教务处",id,
            id==10,id==11,id==12,new RiskCenterReports.Input(id,"BX"+id,12345,10000,RiskPolicies.Basis.unit_price),
            true,1,0,0,null);
    }
    private ApprovalSummary.Brief brief(long id) {
        return new ApprovalSummary.Brief(id,2,id==6,id==3,true,0,
            0,id==5?1:0,false,id==7?1:0,id==7?1:0,0,0,id==7?1:0,id==9?1:0,
            id==9?1:0,0,0,10000,"unit_price",List.of());
    }

    @Test void paginationNeverTruncatesGlobalCountsAmountsOrPriority() {
        var rows=new ArrayList<PendingQueue.Row>();
        var briefs=new HashMap<Long,ApprovalSummary.Brief>();
        for(long i=500;i>0;i--) {
            rows.add(row(i));
            briefs.put(i,brief(i));
        }
        rows.add(row(1)); // a duplicate join must not inflate the totals
        var first=PendingQueue.select(rows,briefs,"","all",1,12);
        assertEquals(500,first.total());
        assertEquals("6172500",first.totalCents());
        assertEquals(12,first.ids().size());
        assertEquals(500,first.ids().getFirst());
        assertEquals(3,first.board().counts().get("risk"));
        assertEquals(4,first.board().counts().get("review"));
        for(var key:List.of("receipt","contract","joint","final","budget","wait"))
            assertEquals(1,first.board().counts().get(key));
        assertEquals(3,first.board().focus().id());
        var last=PendingQueue.select(rows,briefs,"","all",Integer.MAX_VALUE,12);
        assertEquals(42,last.page());
        assertEquals(8,last.ids().size());
        assertEquals(1,last.ids().getLast());
        var selected=PendingQueue.select(rows,briefs,"教务处","risk",1,2);
        assertEquals(3,selected.total());
        assertEquals("37035",selected.totalCents());
        assertEquals(List.of(7L,5L),selected.ids());
        assertEquals(250,selected.board().counts().get("all"));
        assertEquals(2,selected.board().units().size());
    }
    @Test void missingStaleOrMismatchedEvidenceCannotBeClassifiedAsRiskOrGreen() {
        var rows=List.of(row(5),row(3),row(9));
        var stale=new ApprovalSummary.Brief(3,1,false,true,true,0,0,1,false,0,0,0,0,0,0,0,0,0,10000,"unit_price",List.of());
        var briefs=Map.of(5L,brief(7),3L,stale);
        var result=PendingQueue.select(rows,briefs,"","unknown",1,12);
        assertEquals(List.of(5L,3L,9L),result.ids());
        assertNull(result.board().focus().brief());
        var filtered=PendingQueue.select(rows,briefs,"","risk",2,12);
        assertEquals("0",filtered.totalCents());
        assertEquals(1,filtered.page());
        assertTrue(filtered.ids().isEmpty());
        assertNull(filtered.board().focus());
    }
    @Test void peerEditsCrossDocumentDuplicatesAndNewChecksInvalidateBriefs() {
        var key=new PendingBriefs.Stamp("ocr",1,2,"approved",List.of());
        var duplicate=new FinanceReview.Issue("duplicate_invoice","warning","重复",2L,null);
        assertNotEquals(key,new PendingBriefs.Stamp("ocr",1,2,"approved",List.of(duplicate)));
        assertNotEquals(key,new PendingBriefs.Stamp("ocr",1,3,"approved",List.of()));
        assertNotEquals(key,new PendingBriefs.Stamp("ocr",2,2,"approved",List.of()));
        assertNotEquals(key,new PendingBriefs.Stamp("ocr",1,2,"rechecked",List.of()));
        assertNotEquals(key,new PendingBriefs.Stamp("replaced",1,2,"approved",List.of()));
    }
}
