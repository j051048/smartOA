package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import cn.campus.office.platform.QualityReview.*;
import cn.campus.office.platform.ModelSettings.*;

class QualityReviewTest {
    private static Result answer(Boolean positive) {
        return new Result("a","synthetic",positive==null?"INVALID":"OK",null,"0.000204",positive,137,11);
    }
    private static Item trial(int id,Boolean base,Boolean prediction) {
        return new Item(QualitySamples.STANDARD.get(id-1),answer(base),answer(prediction));
    }
    @Test void confusionMatrixAndPrecisionPreservingCost() {
        var score=QualityReview.score(List.of(trial(1,true,true),trial(2,false,true),trial(3,true,false),trial(4,false,false)),true);
        assertEquals(new Stats(1,1,1,1,0,548,44,"0.000816",50.0,50.0,50.0),score);
    }
    @Test void incompleteOrUnusableOutputCannotPass() {
        var missing=List.of(trial(1,true,null),trial(2,false,false));
        var score=QualityReview.score(missing,true);
        assertEquals(1,score.failed());
        assertNull(score.missRate());
        assertEquals("0.000408",score.cost());
        assertThrows(IllegalStateException.class,()->QualityReview.alert(missing));
        assertNull(QualityReview.score(List.of(),true).accuracy());
    }
    @Test void noCrossSceneMaskingOrAverageCompensation() {
        var pairs=List.of(trial(1,true,false),trial(2,false,false),trial(3,false,true),trial(4,false,false));
        assertEquals(QualityReview.score(pairs,true).accuracy(),QualityReview.score(pairs,false).accuracy());
        assertTrue(QualityReview.alert(pairs).contains("漏报"));
        assertTrue(QualityReview.alert(List.of(trial(3,true,true),trial(4,false,true))).contains("误报"));
        assertEquals("",QualityReview.alert(List.of(trial(3,true,true),trial(4,false,false))));
    }
    @Test void fairComparisonUsesLiveModelAndSlotEvenAfterTemporaryDisable() {
        var original=new Provider("default","校内","stable",true,120,360);
        var active=List.of(new Route("guide","default",true));
        var refs=new HashMap<String,Provider>();
        ModelSettings.addActive(new Policy(null,List.of(original),active),refs);
        var later=new Provider("default","新","next",true,120,360);
        ModelSettings.addActive(new Policy(0L,List.of(later),List.of(new Route("guide","default",false))),refs);
        assertEquals(original,refs.get("guide"));
        assertEquals(Map.of("guide",later),ModelSettings.changes(refs,new Policy(0L,List.of(later),active)));
        assertTrue(ModelSettings.changes(refs,new Policy(15L,List.of(new Provider("default","新名称","stable",true,40,30)),active)).isEmpty());
        assertFalse(ModelSettings.same(original,new Provider("a","校内","stable",true,120,360)));
    }
}
