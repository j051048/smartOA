package cn.campus.office.platform;

import java.nio.file.Path;
import java.nio.file.Files;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import static cn.campus.office.platform.LocalDocumentProcess.Queue.*;
import static org.junit.jupiter.api.Assertions.*;

class RuntimeHealthTest {
    @Test void minuteWindowsAndHeartbeatsDoNotContainFormMetrics() {
        var meter=new RuntimeMetrics();
        long now=60000L*100;
        meter.observe(now-60*60000L,1234,400,true);
        meter.observe(now-5*60000L,200,400,true);
        meter.observe(now-4*60000L,110,200,true);
        meter.observe(now,60,500,true);
        meter.observe(now,70,409,true);
        var p=meter.performance(now);
        assertEquals(3,p.requests());
        assertEquals(1,p.serverErrors());
        assertEquals(80L,p.meanMs());
        assertEquals(new RuntimeMetrics.Forms(2,1),meter.forms(now));
        assertEquals(new RuntimeMetrics.Forms(0,0),meter.forms(now+60*60000L));
        assertNull(meter.performance(now+5*60000L).meanMs());
        assertEquals(",\"performance\":{\"requests\":3,\"serverErrors\":1,\"meanMs\":80,\"cpuPercent\":null,\"memoryPercent\":47}",
            RuntimeHealth.heartbeatMetrics(new RuntimeMetrics.Performance(3,1,80L,null,47)));
    }

    @Test void aggregateOnlyActualSubmissionsAndNeverRetainPayloads() throws Exception {
        var metrics=new RuntimeMetrics();
        for(var path:List.of("claims","claim-drafts/42/submit","claim-drafts/42","claims/42/decisions","status","admin/runtime-health")){
            var request=new org.springframework.mock.web.MockHttpServletRequest("POST","/api/v1/"+path);
            request.addHeader("Authorization","TEST_PRIVATE_VALUE");
            request.setContent("TEST_PRIVATE_VALUE".getBytes());
            var res=new org.springframework.mock.web.MockHttpServletResponse();
            metrics.doFilter(request,res,(q,r)->res.setStatus(400));
        }
        long now=System.currentTimeMillis();
        assertEquals(new RuntimeMetrics.Forms(2,2),metrics.forms(now));
        assertEquals(4,metrics.performance(now).requests());
        assertFalse(RuntimeHealth.heartbeatMetrics(metrics.performance(now)).contains("TEST_PRIVATE_VALUE"));
    }

    @Test void publishesOnlyTimeAndAlertCodes(@org.junit.jupiter.api.io.TempDir Path root) throws Exception {
        var health=new RuntimeHealth(()->List.of(new RuntimeHealth.Queue("joint",10,1,3,608)),
            ()->true,()->false,600,3);
        var file=root.resolve("runtime-health.json");
        health.monitor();
        assertFalse(Files.exists(file));
        assertThrows(IllegalArgumentException.class,()->health.heartbeatDirectory("relative"));
        health.heartbeatDirectory(root.toString());
        health.monitor();
        var stamp=Instant.parse(health.sample(Instant.now()).checkedAt()).toEpochMilli();
        assertEquals("{\"at\":"+stamp+",\"alerts\":[\"ocr\",\"joint_slow\",\"joint_failures\"]}",Files.readString(file));
        var healthy=new RuntimeHealth(List::of,()->true,()->true,600,3);
        healthy.heartbeatDirectory(root.toString());
        healthy.monitor();
        assertTrue(Files.readString(file).endsWith("\"alerts\":[]}"));
        Files.delete(file);
        Files.delete(root);
        assertDoesNotThrow(healthy::monitor);
    }
    private static OfficeSecurity.Ticket account(String role,boolean enabled) {
        return new OfficeSecurity.Ticket("unused",new OfficeStore.Account(1,"name","name",1,"unit",List.of(role),enabled));
    }

    @Test void doesNotProbeOrLeakWhenUnauthorized() {
        var checks=new AtomicInteger();
        var health=new RuntimeHealth(()->{ checks.incrementAndGet();return List.of(); },()->true,()->true,600,3);
        assertEquals(403,assertThrows(OfficeError.class,()->health.report(null)).status);
        for(var ticket:List.of(account("administrator",true),account("super_admin",false),account("finance",true))) {
            assertEquals(403,assertThrows(OfficeError.class,()->health.report(ticket)).status);
        }
        assertEquals(0,checks.get());
        var first=health.report(account("super_admin",true));
        assertEquals("ok",first.status());
        assertSame(first,health.report(account("super_admin",true)));
        assertEquals(1,checks.get());
    }

    @Test void aggregatesLimitsAndRecoversWithoutExposingExceptions() {
        var calls=new AtomicInteger();
        var health=new RuntimeHealth(()->switch(calls.incrementAndGet()) {
            case 1->throw new IllegalStateException("sensitive");
            case 2->List.of(new RuntimeHealth.Queue("preview",1,1,2,599),
                new RuntimeHealth.Queue("joint",1,0,3,600));
            default->List.of();
        },()->calls.get()>1,()->{
            if(calls.get()==1) throw new IllegalArgumentException("sensitive");
            return true;
        },600,3);
        var first=health.sample(Instant.EPOCH);
        assertEquals("degraded",first.status());
        assertFalse(first.database() || first.ocr() || first.risk());
        assertEquals(List.of("database","risk","ocr"),first.alerts());
        assertTrue(first.queues().isEmpty());
        assertFalse(first.toString().contains("sensitive"));
        var second=health.sample(Instant.EPOCH.plusSeconds(60));
        assertTrue(second.database() && second.ocr() && second.risk());
        assertEquals(List.of("joint_slow","joint_failures"),second.alerts());
        assertEquals("ok",health.sample(Instant.EPOCH.plusSeconds(120)).status());
        assertThrows(IllegalArgumentException.class,()->new RuntimeHealth(List::of,()->true,()->true,0,1));
        assertThrows(IllegalArgumentException.class,()->new RuntimeHealth(List::of,()->true,()->true,1,0));
    }

    @Test void nonBlockingFifoAdmissionsReleaseOnError() {
        assertThrows(IllegalArgumentException.class,()->new LocalDocumentProcess.Slots(0));
        assertThrows(IllegalArgumentException.class,()->new LocalDocumentProcess.Slots(6));
        var slots=new LocalDocumentProcess.Slots(1);
        var accepted=new ArrayList<String>();
        slots.poll(FINANCE,()->{
            accepted.add("finance");
            slots.poll(CONTRACT,()->fail("must leave the next task in its DB queue"));
            slots.poll(JOINT,()->fail("must not wait for a running process"));
        });
        slots.poll(FINANCE,()->fail("must respect waiting queues"));
        slots.poll(JOINT,()->fail("cannot jump ahead"));
        assertThrows(IllegalStateException.class,()->slots.poll(CONTRACT,()->{
            accepted.add("contract");
            throw new IllegalStateException();
        }));
        slots.poll(JOINT,()->accepted.add("joint"));
        slots.poll(FINANCE,()->accepted.add("finance"));
        assertEquals(List.of("finance","contract","joint","finance"),accepted);
    }

    @Test void executableSupportsWindowsAndLinuxWithoutShellExpansion() {
        assertTrue(LocalDocumentProcess.pythonPath(null,true).endsWith(Path.of("Scripts","python.exe")));
        assertTrue(LocalDocumentProcess.pythonPath("",false).endsWith(Path.of("bin","python3")));
        var configured=Path.of("校园 OA","python").toAbsolutePath();
        assertEquals(configured,LocalDocumentProcess.pythonPath(configured.toString(),false));
        assertThrows(IllegalArgumentException.class,()->LocalDocumentProcess.pythonPath("python -c",false));
    }
}
