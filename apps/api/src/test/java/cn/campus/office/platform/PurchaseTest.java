package cn.campus.office.platform;

import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static cn.campus.office.platform.PurchaseSettlement.Mapping;

class PurchaseTest {
    private Map<String,Object> application() {
        return new HashMap<>(Map.of("requestId","request_123456","title","采购食品","reason","日常供餐","supplier","星河",
            "amountCents",1000,"budgetYear",2026,"budgetVersion",1,"projectCode","MEAL-1"));
    }
    @Test void applyRequiresExactFenAndProject() {
        var body=application();
        assertEquals(1000,PurchaseService.Apply.parse(body).amount());
        for(Object bad:List.of(0,-1,1.5,"1",Long.MAX_VALUE)) {
            body.put("amountCents",bad);
            assertThrows(OfficeError.class,()->PurchaseService.Apply.parse(body));
        }
        var absent=application();
        absent.keySet().removeAll(Set.of("budgetYear","budgetVersion","projectCode"));
        assertThrows(OfficeError.class,()->PurchaseService.Apply.parse(absent));
        absent.put("projectCode","MEAL-1");
        assertThrows(OfficeError.class,()->PurchaseService.Apply.parse(absent));
    }
    @Test void requesterCannotSetStateOrOwner() {
        for(String k:List.of("ownerId","reviewer","heldCents","state","warning","approved")) {
            var body=application();
            body.put(k,12);
            assertThrows(OfficeError.class,()->PurchaseService.Apply.parse(body));
        }
    }
    @Test void supplierBatchKeyUsesCompatibilityNormalizationAndHasNoConcatenationAmbiguity() {
        assertArrayEquals(PurchaseService.batchKey("星 河","ＰＣ-１２ ３"),PurchaseService.batchKey("星河","pc-123"));
        assertFalse(Arrays.equals(PurchaseService.batchKey("星河","1"),PurchaseService.batchKey("校园","1")));
        assertFalse(Arrays.equals(PurchaseService.batchKey("星河","12"),PurchaseService.batchKey("星河1","2")));
    }
    private static MaterialRules.Requirement req(String code,int min,int max) {
        return new MaterialRules.Requirement(code,code,min,max);
    }
    private static MaterialRules.Rule rule(MaterialRules.Requirement... requirements) {
        return new MaterialRules.Rule("procurement",1,500000,List.of(requirements),true);
    }
    @Test void compatiblePilotAndFormalPoliciesRetainTheirOwnLimits() {
        var pilot=rule(req("voucher",1,3));
        assertEquals(new Mapping("voucher","voucher",false),Mapping.of(pilot,2));
        assertThrows(OfficeError.class,()->Mapping.of(pilot,3));
        var formal=rule(req("invoice",1,1),req("receipt",1,6),req("contract",1,1),req("application_a",1,1));
        assertEquals(new Mapping("invoice","receipt",true),Mapping.of(formal,5));
        assertThrows(OfficeError.class,()->Mapping.of(formal,6));
        assertThrows(OfficeError.class,()->Mapping.of(rule(req("receipt",1,4)),1));
    }
    @Test void cannotTreatPendingOrConflictingOcrAsSuccessfulReview() {
        var running=new PurchaseFiles.Review("running",List.of(),List.of());
        var done=new PurchaseFiles.Review("ready",List.of(),List.of("供货方不符"));
        assertThrows(OfficeError.class,()->new PurchaseFiles.Inspection(running,false).confirm());
        assertThrows(OfficeError.class,()->new PurchaseFiles.Inspection(done,true).confirm());
        assertEquals(800,new PurchaseFiles.Inspection(done,false,800L).limit(1000));
        assertEquals(1000,new PurchaseFiles.Inspection(done,true,1200L).limit(1000));
        assertEquals(1000,new PurchaseFiles.Inspection(done,false).limit(1000));
        assertDoesNotThrow(()->new PurchaseFiles.Inspection(new PurchaseFiles.Review("failed",List.of(),List.of()),false).confirm());
        assertFalse(PurchaseFiles.different("星河（厦门）公司","星河(厦门)公司"));
        assertTrue(PurchaseFiles.different("00000001","00000002"));
    }
    static OfficeStore.Account user(long id,String role) {
        return new OfficeStore.Account(id,"staff","试点用户",3,"教学部",List.of(role),true);
    }
    private static PurchaseBook.Entry entry(boolean mine,boolean receiver,long pending,long paid) {
        var row=new PurchaseBook.Row(1,"CG-1","采购","供应商","老师","教学部",2,"active",1L,"食堂",2026,"MEAL",
            "项目",5000,5000-paid,2000,0,paid,false,mine,false,"","");
        return new PurchaseBook.Entry(row,1,3,2,3,receiver,1,"申请",10L,11L,pending,true,true,true);
    }
    @Test void independentAcceptanceAndFinance() {
        var teacher=user(1,"teacher");
        var head=user(2,"department_head");
        var finance=user(3,"finance");
        assertTrue(PurchaseBook.applicant(teacher));
        assertFalse(PurchaseBook.member(user(4,"super_admin")));
        assertFalse(PurchaseBook.member(user(5,"vendor")));
        assertFalse(PurchaseBook.applicant(user(6,"administrator")));
        assertEquals(List.of("deliver","invoice","claim"),entry(true,false,1000,0).actions(teacher));
        assertTrue(entry(false,false,1000,0).actions(head).isEmpty());
        assertEquals(List.of("accept","refuse"),entry(false,true,1000,0).actions(head));
        assertEquals(List.of("verify","deny"),entry(false,false,1000,0).actions(finance));
        assertFalse(entry(false,true,1000,0).privateFiles(head));
        assertTrue(entry(false,false,1000,0).privateFiles(finance));
        assertFalse(entry(false,false,1000,0).visible(user(7,"finance")));
    }
    @Test void unusedBalanceCanOnlyCloseAfterAllAcceptedBatchesAreSettled() {
        var teacher=user(1,"teacher");
        assertFalse(entry(true,false,1000,2000).actions(teacher).contains("close"));
        assertFalse(entry(true,false,0,1000).actions(teacher).contains("close"));
        assertTrue(entry(true,false,0,2000).actions(teacher).contains("close"));
    }
}
