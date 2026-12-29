package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class FinanceClearanceTest {
    private JointReview.Evidence title(String text) {
        return new JointReview.Evidence("kind",1,1,List.of(0d,0d,1d,1d),text,1);
    }

    @Test void evidenceUsesOriginalHeadingOnly() {
        assertEquals("A",FinanceClearance.printedEdition(List.of(title("事前申请单（Ａ版）"))));
        assertEquals("B",FinanceClearance.printedEdition(List.of(title("学校 B 版事前申请单"))));
        assertEquals("C",FinanceClearance.printedEdition(List.of(title("事前申请表 C"))));
        assertEquals("",FinanceClearance.printedEdition(List.of(title("ABC学校事前申请单"))));
        assertEquals("",FinanceClearance.printedEdition(List.of(title("事前申请单A"),title("事前申请单B"))));
    }

    @Test void receiptRequiresTraceableFacts() {
        assertEquals("manual",FinanceClearance.receiptMode(null,false));
        var line=new FinanceReview.Line("展示台","1",100000L,100000L,1,"展示台",1,1,List.of(),null,null,null);
        var bill=new FinanceReview.DocumentReview(3,"receipt","receipt","ready","receipt","local",1,false,null,null,
            100000L,List.of(line),List.of(),null,null,null,null,null);
        assertEquals("normal",FinanceClearance.receiptMode(bill,false));
        assertEquals("warning",FinanceClearance.receiptMode(bill,true));
    }

    @Test void changedEvidenceDoesNotInheritAnOpinion() {
        var prior=new FinanceClearance.Item("receipt-4","签收单","receipt",4L,List.of(),"first");
        var latest=new FinanceClearance.Item("receipt-4","签收单","explain",4L,List.of(),"second");
        var hint=new FinanceClearance.Item("hint","提示","info",null,List.of(),"hint");
        var log=List.of(new FinanceClearance.Entry(prior,"复核人","manual","已核对","now",false,3,100000,"unit_price"));
        assertTrue(FinanceClearance.cleared(prior,log));
        assertFalse(FinanceClearance.cleared(latest,log));
        assertTrue(FinanceClearance.cleared(hint,List.of()));
        assertTrue(new FinanceFollowups.Watch(1,"first",null,0).changed(new FinanceFollowups.Status("second",false)));
    }
}
