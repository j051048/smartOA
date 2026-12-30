package cn.campus.office.platform;

import java.time.LocalDate;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.TravelRules.*;

class TravelRulesTest {
    private static final LocalDate START=LocalDate.of(2028,2,28), END=START.plusDays(2);
    private static final Policy POLICY=new Policy(3,35000,10000,8000,3,80,"校内出差标准");
    private static Apply apply(long loan) {
        return new Apply("travel-request",3,"甲","乙",START,END,"培训",10003,loan,new Budgets.Choice(2028,1,"test"));
    }
    private static Map<String,Object> leg(LocalDate date,String from,String to) {
        return Map.of("date",date.toString(),"from",from,"to",to,"mode","动车","amountCents",10000L);
    }
    private static Expense expense(List<?> legs,long hotel,long meal,long local,long limit) {
        return Expense.read(new Fields(Map.of("legs",legs,"lodgingCents",hotel,"mealCents",meal,"localCents",local)),
            POLICY,"甲","乙",START,END,limit);
    }
    private static final List<?> ROUTE=List.of(leg(START,"甲","乙"),leg(END,"乙","甲"));

    @Test void capFloorsFractionOfFenAndRespectsEffectiveVersion() {
        apply(8002).check(POLICY,START);
        assertThrows(OfficeError.class,()->apply(8003).check(POLICY,START));
        assertThrows(OfficeError.class,()->apply(1).check(POLICY,END));
        assertThrows(OfficeError.class,()->apply(0).check(new Policy(4,0,0,0,5,80,"新"),START));
    }
    @Test void leapDayCountsAsOneDayAndTwoNightsAcrossThreeDays() {
        assertEquals(144000,expense(ROUTE,70000,30000,24000,144000).total());
        assertThrows(OfficeError.class,()->expense(ROUTE,70001,0,0,150000));
        assertThrows(OfficeError.class,()->expense(ROUTE,0,30001,0,150000));
        assertThrows(OfficeError.class,()->expense(ROUTE,0,0,24001,150000));
        assertThrows(OfficeError.class,()->expense(ROUTE,70000,30000,24000,143999));
    }
    @Test void everySegmentMustConnectAndReachTheApprovedCity() {
        for(var route:List.of(List.of(leg(START,"甲","乙"),leg(END,"丙","甲")),
                               List.of(leg(START,"甲","丙"),leg(END,"丙","甲")),
                               List.of(leg(START,"甲","乙"),leg(END.minusDays(1),"乙","甲")),
                               List.of(leg(START,"甲","乙"),leg(END,"乙","丙"),leg(START,"丙","甲"))))
            assertThrows(OfficeError.class,()->expense(route,0,0,0,100000));
        assertEquals(30000,expense(List.of(leg(START,"甲","丙"),leg(START.plusDays(1),"丙","乙"),leg(END,"乙","甲")),0,0,0,30000).total());
    }
    @Test void disallowMalformedSegmentAmountsAndUntrustedInput() {
        var leg=new HashMap<>(leg(START,"甲","乙"));
        for(Object amount:List.of("1",1.5,-1,0x7fffffffffffffffL)) {
            leg.put("amountCents",amount);
            assertThrows(OfficeError.class,()->expense(List.of(leg,ROUTE.getLast()),0,0,0,50000));
        }
        leg.put("amountCents",100);leg.put("offsetCents",1);
        assertThrows(OfficeError.class,()->expense(List.of(leg,ROUTE.getLast()),0,0,0,50000));
    }
    @Test void netExpenseEqualsDisbursementsLessRefundAndNoOverlappingDirections() {
        for(long loan:List.of(0L,1L,19999L,20000L,20001L,99999999999L))for(long actual:List.of(0L,20000L,99999999999L)) {
            var net=Net.of(loan,actual);
            assertEquals(actual,loan+net.supplement()-net.refund());
            assertEquals(actual,net.offset()+net.supplement());
            assertEquals(loan,net.offset()+net.refund());
            assertTrue(net.supplement()==0 || net.refund()==0);
        }
    }
}
