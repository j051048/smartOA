package cn.campus.office.platform;

import java.io.*;
import java.util.concurrent.*;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import static org.junit.jupiter.api.Assertions.*;

@Timeout(10)
class FinanceProcessesTest {
    static final byte[] FIRST=new byte[15], SECOND=new byte[20];
    static final class Child extends Process {
        final CountDownLatch stopped=new CountDownLatch(1), reading=new CountDownLatch(1);
        final ByteArrayOutputStream requests=new ByteArrayOutputStream();
        final InputStream replies;
        Child(byte[]... sources) throws IOException {
            var buffer=new ByteArrayOutputStream();
            var writer=new DataOutputStream(buffer);
            for(var body:sources) {
                writer.writeInt(2);
                writer.writeByte(1);
                writer.write(OfficeStore.digest(body));
                writer.writeBytes("{}");
            }
            replies=sources.length>0?new ByteArrayInputStream(buffer.toByteArray()):new InputStream() {
                public int read() throws IOException {
                    reading.countDown();
                    try { stopped.await(); }
                    catch(InterruptedException end) { throw new IOException(); }
                    return -1;
                }
            };
        }
        public InputStream getInputStream() { return replies; }
        public OutputStream getOutputStream() { return requests; }
        public InputStream getErrorStream() { return InputStream.nullInputStream(); }
        public int waitFor() throws InterruptedException { stopped.await(); return 0; }
        public int exitValue() { if(isAlive()) throw new IllegalThreadStateException(); return 0; }
        public boolean isAlive() { return stopped.getCount()!=0; }
        public void destroy() { stopped.countDown(); }
        public Stream<ProcessHandle> descendants() { return Stream.empty(); }
    }

    @Test void reusesOneIdleModelAndRejectsStaleEvidence() throws Exception {
        var child=new Child(FIRST,SECOND,SECOND);
        try(var pool=new FinanceProcesses(10000)) {
            assertNull(pool.run(()->child,"invoice",FIRST,100,2000).error());
            assertNull(pool.run(()->fail("should reuse"),"receipt",SECOND,100,2000).error());
            assertEquals(2*(5+7)+FIRST.length+SECOND.length,child.requests.size());
            assertEquals("recognition_failed",pool.run(()->fail("no retry"),"receipt",FIRST,100,2000).error());
            assertFalse(child.isAlive());
        }
    }

    @Test void idleDeadlineAndShutdownBothReleaseChildren() throws Exception {
        var first=new Child(FIRST);
        var second=new Child(SECOND);
        try(var pool=new FinanceProcesses(40)) {
            assertNull(pool.run(()->first,"voucher",FIRST,100,2000).error());
            assertTrue(first.stopped.await(2,TimeUnit.SECONDS));
            assertNull(pool.run(()->second,"receipt",SECOND,100,2000).error());
        }
        assertFalse(second.isAlive());
    }

    @Test void brokenIdlePipeRetriesOnceAndOversizeResponseIsRejected() throws Exception {
        var first=new Child(FIRST);
        var second=new Child(SECOND,FIRST);
        try(var pool=new FinanceProcesses(10000)) {
            assertNull(pool.run(()->first,"voucher",FIRST,100,2000).error());
            assertNull(pool.run(()->second,"receipt",SECOND,100,2000).error());
            assertFalse(first.isAlive());
            assertEquals("recognition_failed",pool.run(()->fail("no retry"),"invoice",FIRST,1,2000).error());
            assertFalse(second.isAlive());
        }
    }

    @Test void stalledReaderDoesNotBlockAnotherSlotAndCannotPoisonNextJob() throws Exception {
        var stalled=new Child();
        var other=new Child(SECOND);
        try(var io=Executors.newVirtualThreadPerTaskExecutor(); var pool=new FinanceProcesses(10000)) {
            var slow=io.submit(()->pool.run(()->stalled,"invoice",FIRST,100,800));
            assertTrue(stalled.reading.await(2,TimeUnit.SECONDS));
            assertNull(pool.run(()->other,"receipt",SECOND,100,2000).error());
            assertEquals("timeout",slow.get().error());
            assertFalse(stalled.isAlive());
            assertTrue(other.isAlive());
        }
    }
}
