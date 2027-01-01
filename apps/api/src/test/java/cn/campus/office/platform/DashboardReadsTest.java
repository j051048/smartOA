package cn.campus.office.platform;

import java.util.Map;
import java.util.concurrent.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class DashboardReadsTest {
    @Test void scopedInFlightOnlyAndRetryAfterErrors() throws Exception {
        var group=new DashboardReads.Group<String>();
        var ticket=new OfficeSecurity.Ticket("synthetic",PilotTest.person(1,1,"teacher"));
        var key=new DashboardReads.Key(ticket,Map.of(),0);
        var started=new CountDownLatch(1);
        var finish=new CountDownLatch(1);
        try (var executor=Executors.newVirtualThreadPerTaskExecutor()) {
            var first=executor.submit(()->group.one(key,()->{
                started.countDown();
                try { assertTrue(finish.await(5,TimeUnit.SECONDS)); }
                catch(InterruptedException e) { throw new AssertionError(e); }
                return "first";
            }));
            try {
                assertTrue(started.await(5,TimeUnit.SECONDS));
                var other=new OfficeSecurity.Ticket("other",ticket.user());
                assertEquals("other",group.one(new DashboardReads.Key(other,Map.of(),0),()->"other"));
                assertEquals("write",group.one(new DashboardReads.Key(ticket,Map.of(),1),()->"write"));
                assertEquals("page",group.one(new DashboardReads.Key(ticket,Map.of("page","2"),0),()->"page"));
            } finally { finish.countDown(); }
            assertEquals("first",first.get());
        }
        assertThrows(IllegalStateException.class,()->group.one(key,()->{throw new IllegalStateException();}));
        assertEquals("fresh",group.one(key,()->"fresh"));
    }
}
