package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import cn.campus.office.platform.MaterialRules.*;
import cn.campus.office.platform.MaterialCatalog.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.reimbursement.MaterialPolicy.MAX_CENTS;
import static org.junit.jupiter.api.Assertions.*;

class MaterialImpactTest {
    private static final Requirement INVOICE=new Requirement("invoice","发票",1,2);
    private static final Requirement RECEIPT=new Requirement("receipt","签收单",1,1);

    private static Rule band(long from,long to,boolean confirmed,Requirement... items) {
        return new Rule("travel",from,to,List.of(items),confirmed);
    }
    private static Edition edition(int version,boolean formal,Rule... rules) {
        return new Edition(version+20,100000,new Policy(version,"原制度","now","校方",List.of(rules),formal,"依据"));
    }
    private static MaterialImpact compare(Edition previous,Rule... next) {
        return new MaterialImpact(previous,new MaterialRules("新制度",List.of(next)),true);
    }

    @Test void rangeIntersectionsPreserveInclusiveBoundariesAndCheckFilesSeparatelyFromConfirmation() {
        var old=edition(10,true,band(1,100,true,INVOICE),band(101,MAX_CENTS,true,RECEIPT));
        var report=compare(old,band(1,99,true,INVOICE),band(100,MAX_CENTS,false,INVOICE,RECEIPT));
        report.count("draft","travel",0,List.of(),null);
        report.count("draft","travel",99,List.of("invoice"),null);
        report.count("draft","travel",100,List.of("invoice"),null);
        report.count("rejected","travel",101,List.of("invoice","receipt"),null);
        report.count("rejected","travel",MAX_CENTS,List.of("invoice","receipt",""),null);
        var view=report.view();
        assertEquals(10,view.baseVersion());
        assertEquals(11,view.nextVersion());
        assertEquals(List.of(1L,100L,101L),view.changes().stream().map(MaterialImpact.Change::fromCents).toList());
        assertEquals(List.of(99L,100L,MAX_CENTS),view.changes().stream().map(MaterialImpact.Change::toCents).toList());
        assertEquals(new MaterialImpact.Counts(3,2,1,1,1),view.drafts());
        assertEquals(new MaterialImpact.Counts(2,2,0,2,1),view.returned());
        assertEquals(1,view.changes().get(1).drafts());
        assertEquals(2,view.changes().get(2).returned());
        assertEquals(old.match("travel",100),view.changes().get(1).before());
    }

    @Test void olderInFlightClaimsUseTheirOwnFrozenRulesEvenWhenCurrentVersionIsUnchanged() {
        var old=edition(2,true,band(1,MAX_CENTS,true,INVOICE));
        var next=band(1,MAX_CENTS,true,INVOICE,RECEIPT);
        var current=edition(4,true,next);
        var report=compare(current,band(1,MAX_CENTS,true,RECEIPT,INVOICE));
        report.count("draft","travel",1,List.of(),null);
        report.count("in_review","travel",1,List.of("invoice"),old);
        report.count("in_review","travel",1,List.of("invoice","receipt"),current);
        var view=report.view();
        assertTrue(view.changes().isEmpty());
        assertEquals(new MaterialImpact.Counts(1,0,0,0,0),view.drafts());
        assertEquals(new MaterialImpact.Counts(2,1,0,0,1),view.inReview());
        assertThrows(OfficeError.class,()->report.count("in_review","travel",1,List.of(),null));
        assertThrows(OfficeError.class,()->report.count("approved","travel",1,List.of(),current));
    }

    @Test void restoringHistoricalRequirementsDoesNotChangeMatchedInFlightClaims() {
        var old=edition(2,true,band(1,MAX_CENTS,true,INVOICE));
        var current=edition(3,true,band(1,MAX_CENTS,true,RECEIPT));
        var report=compare(current,band(1,MAX_CENTS,true,INVOICE));
        report.count("in_review","travel",22,List.of("invoice"),old);
        report.count("rejected","travel",22,List.of("invoice"),old);
        var view=report.view();
        assertEquals(1,view.changes().getFirst().inReview());
        assertEquals(0,view.inReview().changed());
        assertEquals(1,view.returned().changed());
    }

    @Test void enablingFormalModeChangesEligibilityEvenWithSameUnconfirmedList() {
        var rule=band(1,MAX_CENTS,false,INVOICE);
        var report=compare(edition(1,false,rule),rule);
        report.count("draft","travel",5,List.of("invoice"),null);
        assertEquals(new MaterialImpact.Counts(1,1,0,1,0),report.view().drafts());
        assertFalse(report.view().previousFormal());
        assertTrue(report.view().formal());
    }

    @Test void previewAndPublicationRejectTheSameInvalidOrStaleRequestsBeforeAnyWrite() {
        var catalog=new MaterialCatalog(null,null,null) {
            @Override Edition current() { return edition(4,true,band(1,MAX_CENTS,true,INVOICE)); }
        };
        for(var fields:List.of(new Fields(Map.of("baseVersion",3)),new Fields(Map.of("baseVersion",4,"formal",false)),
            new Fields(Map.of("baseVersion",4,"formal",true,"confirmFormal",false)),
            new Fields(Map.of("baseVersion",4,"formal",true,"confirmFormal",true,"basis","制度","name","新规","rules",List.of())))) {
            var error=assertThrows(OfficeError.class,()->catalog.impact(fields));
            var rejected=assertThrows(OfficeError.class,()->catalog.publish(1,fields));
            assertEquals(error.status,rejected.status);
            assertEquals(error.getMessage(),rejected.getMessage());
        }
    }

    @Test void onlySuperAdministratorMayPreviewAndItCannotAcceptHiddenFilters() {
        var api=new MaterialApi(null,null);
        for(String role:List.of("teacher","administrator","finance","school_leader")) {
            var actor=new Ticket("session",PilotTest.person(10,1,role));
            assertEquals(403,assertThrows(OfficeError.class,()->api.preview(actor,Map.of())).status);
        }
        var root=new Ticket("session",PilotTest.person(10,1,"super_admin"));
        assertEquals(400,assertThrows(OfficeError.class,()->api.preview(root,Map.of("ownerId",1))).status);
    }
}
