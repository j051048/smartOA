package cn.campus.office.platform;

import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.util.LinkedMultiValueMap;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.RiskCenter.*;

class RiskCenterTest {
    private static final Revision REV=new Revision(8,"BX-1",1,"采购","教研组","2026-12-20T23:00:00Z",2,80000,50000);

    private static Query query(String... pairs) {
        var params=new LinkedMultiValueMap<String,String>();
        for(int i=0;i<pairs.length;i+=2) params.add(pairs[i],pairs[i+1]);
        return Query.parse(params);
    }

    private static ContractReview.Document contract(String disposition) {
        var finding=new ContractReview.Finding("warranty","质保期限","medium","试点质保期限过短","建议核实采购约定",
            List.of(new ContractReview.Evidence(2,10,"质保期限为 6 个月",1,List.of(.1,.1,.3,.2))));
        var analysis=new ContractReview.Analysis("学校","企业","A",80000L,List.of(),List.of(finding));
        var review=disposition==null?null:new ContractReview.Review("财务","2026-12-21T01:00:00Z","已核对",false,
            List.of(new ContractReview.Decision("warranty",disposition,"另有补充条款")));
        return new ContractReview.Document(501,"合同.pdf",45,1,"ready",null,false,"PDFium",2,analysis,review);
    }

    @Test void dayRangeIsInclusiveInSchoolTimeAndInputIsStrict() {
        var q=query("from","2026-12-21","to","2026-12-21","q","  教研组  ","size","50");
        assertEquals("教研组",q.q());
        assertEquals(Instant.parse("2026-12-20T16:00:00Z"),q.start());
        assertEquals(Instant.parse("2026-12-21T16:00:00Z"),q.end());
        assertThrows(OfficeError.class,()->query("size","51"));
        assertThrows(OfficeError.class,()->query("page","0"));
        assertThrows(OfficeError.class,()->query("from","2026-02-29"));
        assertThrows(OfficeError.class,()->query("to","2026-12-20","from","2026-12-21"));
        assertThrows(OfficeError.class,()->query("status","open","status","reviewed"));
        assertThrows(OfficeError.class,()->query("actorId","123"));
        assertThrows(OfficeError.class,()->query("q","校".repeat(61)));
    }

    @Test void feedbackIsBoundToTheOriginalAndCannotChangeReview() {
        var open=entries(REV,null,List.of(contract(null)));
        var key=open.keySet().iterator().next();
        assertEquals(REV.id(),revision(key));
        assertEquals("open",row(REV,key,open.get(key),null).status());
        var after=entries(REV,null,List.of(contract("corrected")));
        var original=after.get(key);
        assertNotNull(original);
        assertTrue(original.reviewNote().contains("另有补充条款"));
        assertEquals(2,row(REV,key,original,null).page());
        assertEquals("corrected",row(REV,key,original,null).status());
        assertEquals("reviewed",row(REV,key,original,"confirm").status());
        assertEquals("corrected",row(REV,key,original,"withdraw").status());
        assertEquals("medium",row(REV,key,original,"dismiss").level());
        assertEquals("corrected",original.signal().status());
        var next=new Revision(9,"BX-1",2,"采购","教研组",REV.createdAt(),2,80000,50000);
        assertFalse(entries(next,null,List.of(contract(null))).containsKey(key));
        assertThrows(OfficeError.class,()->revision("0-bad"));
    }

    @Test void withdrawalRequiresAnActiveLatestVersionAndComments() {
        var edit=Change.parse(Map.of("baseId",25,"action","withdraw","note","误操作"));
        var last=new Feedback(25,"dismiss","已排除","财务","2026-12-21T01:00:00Z");
        assertDoesNotThrow(()->edit.check(last,true));
        assertThrows(OfficeError.class,()->new Change(24,"correct","错").check(last,false));
        assertThrows(OfficeError.class,()->new Change(25,"correct","错").check(last,true));
        assertThrows(OfficeError.class,()->new Change(0,"withdraw","错").check(null,false));
        assertThrows(OfficeError.class,()->edit.check(new Feedback(25,"withdraw","","",""),false));
        assertThrows(OfficeError.class,()->Change.parse(Map.of("action","correct","note"," ","baseId",25)));
        assertThrows(OfficeError.class,()->Change.parse(Map.of("action","confirm","note","好","baseId",0,"actor","伪造")));
        assertThrows(OfficeError.class,()->Change.parse(Map.of("action","confirm","note","好","baseId",0.0)));
    }

    @Test void totalsAreFilteredBeforePaginationAndAnonymousResultsContainNoRows() {
        var alerts=new FinanceReview.Result("warning",true,50000,null,80000,80000L,null,List.of(),
            List.of(new FinanceReview.Issue("unit_price_at_or_above_limit","warning","单价达到阈值",502L,1),
                new FinanceReview.Issue("duplicate_invoice","warning","票号重复",502L,1),
                new FinanceReview.Issue("private-unexpected-code","manual_review","仅本单可见的内容",null,null)));
        var page=new Tally(query("kind","finance","level","high","size","1","page","2"),false);
        var summary=new Tally(query(),true);
        entries(REV,alerts,List.of(contract("dismissed"))).forEach((key,value)->{
            var item=row(REV,key,value,null);
            page.accept(item);
            summary.accept(item);
        });
        var data=page.finish();
        assertEquals(2,data.total());
        assertEquals(1,data.rows().size());
        assertEquals(1,data.claims());
        assertEquals(0,data.kinds().get("contract"));
        assertEquals(2,data.levels().get("high"));
        var dashboard=summary.finish();
        assertEquals(4,dashboard.total());
        assertEquals(1,dashboard.statuses().get("corrected"));
        assertTrue(dashboard.rows().isEmpty());
        assertFalse(dashboard.toString().contains("仅本单可见的内容"));
        assertFalse(dashboard.toString().contains("private-unexpected-code"));
        assertFalse(dashboard.toString().contains("教研组"));
    }

    @Test void failedContractsRetainIndependentManualDisposition() {
        var failed=new ContractReview.Document(502,"长合同.pdf",46,2,"failed","识别超页",false,null,0,null,
            new ContractReview.Review("财务","2026-12-21T01:00:00Z","按原件复核",true,List.of()));
        var signals=entries(REV,null,List.of(contract(null),failed)).values();
        assertEquals(2,signals.size());
        var signal=signals.stream().filter(e->e.signal().attachmentId()==502).findFirst().orElseThrow();
        assertEquals("reviewed",signal.signal().status());
        assertEquals("manual",signal.signal().level());
        assertEquals("按原件复核",signal.reviewNote());
    }
}
