package cn.campus.office.platform;

import java.io.*;
import java.time.*;
import java.util.UUID;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import org.junit.jupiter.api.*;
import static org.junit.jupiter.api.Assertions.*;

class ArchiveExportsTest {
    final AtomicLong now=new AtomicLong();
    final Clock clock=new Clock() {
        public Instant instant(){ return Instant.ofEpochMilli(now.get()); }
        public ZoneId getZone(){ return ZoneOffset.UTC; }
        public Clock withZone(ZoneId zone){ return this; }
    };
    final ArchiveDownloadsTest.Transactions manager=new ArchiveDownloadsTest.Transactions();
    final ArchiveDownloads downloads=new ArchiveDownloads(manager);
    final ArchiveExports queue=new ArchiveExports(downloads,clock,100,null);
    final ArchiveExports.Owner owner=new ArchiveExports.Owner(1,"one");
    final ArchiveExports.Owner second=new ArchiveExports.Owner(2,"two");
    ArchiveExports.View job(long id,int size) {
        return queue.submit(owner,id,"DA-"+id,out->out.write(new byte[size]));
    }
    @AfterEach void closed() {
        queue.close();
        assertTrue(queue.list(owner).isEmpty());
        assertEquals(0,manager.active.get());
    }
    @Test void fifoDedupSingleUseAndCapacity() throws Exception {
        var a=job(1,65);
        assertEquals(a.job(),job(1,19).job());
        assertEquals(1,job(2,80).ahead());
        assertEquals(2,job(3,99).ahead());
        assertEquals(409,assertThrows(OfficeError.class,()->job(4,50)).status);
        assertEquals(409,assertThrows(OfficeError.class,()->jobAsOtherSession()).status);
        queue.tick(); queue.tick(); queue.tick();
        var list=queue.list(owner);
        assertEquals("ready",list.getFirst().state());
        assertEquals(65,list.getFirst().bytes());
        assertEquals(300,list.getFirst().remainingSeconds());
        assertEquals("queued",list.getLast().state());
        var output=new ByteArrayOutputStream();
        queue.take(owner,1,a.job(),()->{},size->{
            assertEquals(65,size);
            assertEquals(0,manager.active.get());
            return output;
        });
        assertEquals(65,output.size());
        assertEquals(404,assertThrows(OfficeError.class,()->take(owner,1,a.job())).status);
        queue.tick();
        assertEquals("ready",queue.list(owner).getLast().state());
        queue.cancel(owner,2,list.get(1).job());
        now.set(ArchiveExports.READY_MS);
        assertTrue(queue.list(owner).isEmpty());
        assertEquals(404,assertThrows(OfficeError.class,()->take(owner,3,list.getLast().job())).status);
    }
    void jobAsOtherSession() {
        queue.submit(new ArchiveExports.Owner(1,"new"),4,"DA-4",out->out.write(1));
    }
    void take(ArchiveExports.Owner actor,long claim,UUID id) throws IOException {
        queue.take(actor,claim,id,()->{},size->OutputStream.nullOutputStream());
    }
    @Test void actorSessionAndClaimAreRecheckedBeforeOpeningAStream() {
        var a=job(1,25);
        queue.tick();
        for(var other:new ArchiveExports.Owner[]{second,new ArchiveExports.Owner(1,"new")}) {
            assertTrue(queue.list(other).isEmpty());
            assertEquals(404,assertThrows(OfficeError.class,()->take(other,1,a.job())).status);
            assertEquals(404,assertThrows(OfficeError.class,()->queue.cancel(other,1,a.job())).status);
        }
        assertEquals(404,assertThrows(OfficeError.class,()->take(owner,2,a.job())).status);
        assertEquals(403,assertThrows(OfficeError.class,()->queue.take(owner,1,a.job(),
                ()->{throw OfficeError.forbidden();},size->fail("opened revoked download"))).status);
        assertTrue(queue.list(owner).isEmpty());
    }
    @Test void syncLimitsPreservedOversizeRejectedAndQueueCanRecover() throws IOException {
        var a=job(1,101);
        assertTrue(downloads.acquire());
        assertTrue(downloads.acquire());
        queue.tick();
        assertEquals("queued",queue.list(owner).getFirst().state());
        downloads.release();
        downloads.release();
        queue.tick();
        assertEquals("failed",queue.list(owner).getFirst().state());
        assertEquals(1,manager.rolledBack.get());
        queue.cancel(owner,1,a.job());
        var id=job(2,50).job();
        queue.tick();
        assertTrue(downloads.acquire());
        assertTrue(downloads.acquire());
        assertEquals(409,assertThrows(OfficeError.class,()->take(owner,2,id)).status);
        downloads.release();
        downloads.release();
        assertThrows(IOException.class,()->queue.take(owner,2,id,()->{},length->{throw new IOException();}));
        assertTrue(queue.list(owner).isEmpty());
        job(3,12);
        now.addAndGet(600001);
        queue.tick();
        assertTrue(queue.list(owner).isEmpty());
    }
    @Test void cancelDuringAssemblyAndConcurrentDownloadCannotPublishOrDoubleFree() throws Exception {
        var entered=new CountDownLatch(1);
        var resume=new CountDownLatch(1);
        var a=queue.submit(owner,1,"DA-1",out->{
            entered.countDown();
            try { assertTrue(resume.await(10,TimeUnit.SECONDS)); }
            catch(InterruptedException interrupted) { throw new IOException(interrupted); }
            out.write(5);
        });
        try(var threads=Executors.newVirtualThreadPerTaskExecutor()) {
            var running=threads.submit(queue::tick);
            try {
                assertTrue(entered.await(5,TimeUnit.SECONDS));
                assertEquals("building",queue.list(owner).getFirst().state());
                queue.cancel(owner,1,a.job());
            } finally { resume.countDown(); }
            running.get();
        }
        assertTrue(queue.list(owner).isEmpty());
        assertEquals(1,manager.rolledBack.get());
        var id=job(2,50).job();
        queue.tick();
        queue.take(owner,2,id,()->{},size->{
            assertEquals(409,assertThrows(OfficeError.class,()->take(owner,2,id)).status);
            assertEquals(409,assertThrows(OfficeError.class,()->queue.cancel(owner,2,id)).status);
            queue.close();
            return OutputStream.nullOutputStream();
        });
        assertTrue(queue.list(owner).isEmpty());
    }
}
