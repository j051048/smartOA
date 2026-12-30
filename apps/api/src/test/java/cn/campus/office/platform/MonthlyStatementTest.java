package cn.campus.office.platform;

import java.math.BigDecimal;
import java.time.YearMonth;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

class MonthlyStatementTest {
    private final YearMonth now=YearMonth.of(2027,1),past=now.minusMonths(1);

    @Test void closedMonthWithAllOutcomesAndConsistentEvidenceRequired() {
        assertFalse(MonthlyStatement.blocker(now,now,1,0,0,0).isEmpty());
        assertFalse(MonthlyStatement.blocker(past,now,0,0,0,0).isEmpty());
        assertFalse(MonthlyStatement.blocker(past,now,2,1,1,0).isEmpty());
        assertFalse(MonthlyStatement.blocker(past,now,2,2,1,1).isEmpty());
        assertEquals("",MonthlyStatement.blocker(past,now,2,2,1,0));
        assertEquals("",MonthlyStatement.blocker(past,now,1,0,0,0));
        assertFalse(MonthlyStatement.blocker(past,now,5001,0,0,0).isEmpty());
        assertFalse(MonthlyStatement.blocker(past,now,1,0,120001,0).isEmpty());
    }
    @Test void exactAmountsLongSourceIdsAndRawHashSurviveStorage() {
        var mapper=new ObjectMapper();
        var totals=PointUsage.summarize(100,1,1,0,0,137,11,BigDecimal.valueOf(850),BigDecimal.ZERO,BigDecimal.ZERO);
        var p=new MonthlyStatement.Plan(1,"plan",100,100,0,5,15,1,1,2,3,"","");
        var event=new MonthlyStatement.Line("model","9007199254740997","guide",1,"success",137,11,"0.00085");
        var s=new MonthlyStatement.Snapshot(1,"campus_office",past.toString(),1,false,
            "2026-12-31T16:00:00Z",List.of(p),List.of(event),totals);
        byte[] bytes=mapper.writeValueAsBytes(s);
        assertEquals(s,mapper.readValue(bytes,MonthlyStatement.Snapshot.class));
        assertEquals("99.99915",s.totals().available());
        String digest=ArchiveEvidence.hash(bytes);
        bytes[bytes.length-1]^=1;
        assertNotEquals(digest,ArchiveEvidence.hash(bytes));
    }
}
