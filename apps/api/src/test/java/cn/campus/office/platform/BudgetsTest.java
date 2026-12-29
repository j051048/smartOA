package cn.campus.office.platform;

import java.time.Instant;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.Budgets.*;

class BudgetsTest {
    @Test void remindersRespectOriginalBudgetAndNeverShowBalances() {
        assertTrue(NoticeService.message(1,2,"BX",1,"pending",1,"now",false,false,true).body().contains("预警线"));
        assertFalse(NoticeService.message(1,2,"BX",1,"pending",1,"now",false,false,false).body().contains("预警线"));
        assertTrue(NoticeService.message(1,2,"BX",1,"rejected",1,"now",false,false,false).body().contains("已释放"));
        assertTrue(NoticeService.message(1,2,"BX",1,"archived",4,"now",false,false,true).body().contains("已扣减"));
        assertFalse(NoticeService.message(1,2,"BX",1,"archived",4,"now",false,false,null).body().contains("已扣减"));
    }
    private static Map<String,Object> item(String key,Object limit) {
        return Map.of("code",key,"name","实验耗材","limitCents",limit);
    }
    private static Map<String,Object> unit(int id,Object cap,Map<String,Object> project) {
        return Map.of("unitId",id,"limitCents",cap,"projects",List.of(project));
    }
    private static Map<String,Object> plan() {
        return new HashMap<>(Map.of("year",2026,"baseVersion",1,"limitCents",10000,"warningPercent",80,
            "reason","测试校内分配","units",List.of(unit(1,9000,item("LAB",9000)))));
    }
    private static Overview current() {
        var balance=Balance.of(10000,2000,6000,80);
        var unit=new Unit(1,"教学",balance,List.of(new Project("LAB","材料",balance)));
        return new Overview(2026,2026,1,80,true,balance,List.of(unit),
            List.of(new Department(1,"教学"),new Department(2,"总务")),List.of(),List.of(2026));
    }
    private static void error(int status,Runnable action) {
        assertEquals(status,assertThrows(OfficeError.class,action::run).status);
    }
    @Test void yearChangesAtShanghaiMidnight() {
        assertEquals(2026,year(Instant.parse("2026-12-31T15:59:59.999Z")));
        assertEquals(2027,year(Instant.parse("2026-12-31T16:00:00Z")));
        error(400,()->Plan.parse(plan(),2027));
        error(400,()->Plan.parse(plan(),2020));
        assertEquals(2026,Plan.parse(plan(),2021).year());
    }
    @Test void useExactFenAndCheckInclusiveThreshold() {
        var b=Balance.of(10000,6000,1000,80);
        assertFalse(b.reserve(999,80,"项目"));
        assertTrue(b.reserve(1000,80,"项目"));
        assertTrue(b.reserve(3000,80,"项目"));
        error(409,()->b.reserve(3001,80,"项目"));
        assertEquals("warning",current().balance().status());
        assertEquals("exhausted",Balance.of(1,0,1,100).status());
        error(409,()->Balance.of(0,0,0,100).reserve(1,100,"项目"));
        assertTrue(Balance.of(MAX,MAX-1,0,100).reserve(1,100,"年度"));
    }
    @Test void strictInputAndAllOrNothingChoice() {
        for(var v:List.of(12.5,1.0,-1,0,MAX+1,true,"12345")) {
            var data=plan(); data.put("limitCents",v);
            error(400,()->Plan.parse(data,2026));
        }
        var data=plan(); data.put("baseVersion",0.0);
        error(400,()->Plan.parse(data,2026));
        assertNull(Choice.parse(Map.of("title","示例")));
        error(400,()->Choice.parse(Map.of("budgetYear",2026)));
        error(400,()->Choice.parse(Map.of("budgetYear",2026,"budgetVersion",1,"projectCode","a#")));
        assertEquals(new Choice(2026,1,"AB"),Choice.parse(Map.of("budgetYear",2026,"budgetVersion",1,"projectCode","AB")));
    }
    @Test void allocationTreeAndUniqueness() {
        var data=plan();
        data.put("units",List.of(unit(1,5000,item("AA",5000)),unit(2,5000,item("AA",0))));
        error(400,()->Plan.parse(data,2026));
        data.put("units",List.of(unit(1,5000,item("AA",0)),unit(1,5000,item("BB",0))));
        error(400,()->Plan.parse(data,2026));
        data.put("units",List.of(unit(1,5000,item("AA",5001))));
        error(409,()->Plan.parse(data,2026));
        data.put("units",List.of(unit(1,1,item("AA",0)),unit(2,10000,item("BB",0))));
        error(409,()->Plan.parse(data,2026));
    }
    @Test void immutableIdentitiesAndCommittedFloor() {
        var data=plan();
        Plan.parse(data,2026).check(current());
        data.put("units",List.of(unit(1,8000,item("LAB",8000))));
        Plan.parse(data,2026).check(current());
        data.put("units",List.of(unit(1,8000,item("LAB",7999))));
        error(409,()->Plan.parse(data,2026).check(current()));
        data.put("units",List.of(unit(2,8000,item("LAB",8000))));
        error(409,()->Plan.parse(data,2026).check(current()));
        data.put("units",List.of(unit(3,8000,item("LAB",8000))));
        error(400,()->Plan.parse(data,2026).check(current()));
        var stale=Plan.parse(planWithVersion(0),2026);
        error(409,()->stale.check(current()));
    }
    private static Map<String,Object> planWithVersion(int v) {
        var p=plan(); p.put("baseVersion",v); return p;
    }
}
