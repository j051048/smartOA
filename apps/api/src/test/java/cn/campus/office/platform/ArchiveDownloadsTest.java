package cn.campus.office.platform;

import java.io.*;
import java.util.Random;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.*;
import org.springframework.transaction.support.SimpleTransactionStatus;
import static org.junit.jupiter.api.Assertions.*;

class ArchiveDownloadsTest {
    static final class Transactions implements PlatformTransactionManager {
        final AtomicInteger active=new AtomicInteger(),started=new AtomicInteger(),rolledBack=new AtomicInteger();
        @Override public TransactionStatus getTransaction(TransactionDefinition definition) {
            assertEquals(TransactionDefinition.ISOLATION_REPEATABLE_READ,definition.getIsolationLevel());
            started.incrementAndGet();
            active.incrementAndGet();
            return new SimpleTransactionStatus();
        }
        @Override public void commit(TransactionStatus status) { active.decrementAndGet(); }
        @Override public void rollback(TransactionStatus status) {
            rolledBack.incrementAndGet();
            active.decrementAndGet();
        }
    }

    @Test void deliversExactMultiBlockBytesOnlyAfterCommit() throws Exception {
        var transactions=new Transactions();
        var downloads=new ArchiveDownloads(transactions);
        byte[] input=new byte[1024*1024+13];
        new Random(42).nextBytes(input);
        var result=new ByteArrayOutputStream();
        downloads.send(stream->{
            assertEquals(1,transactions.active.get());
            stream.write(input,0,1);
            stream.write(input,1,input.length-1);
        },length->{
            assertEquals(0,transactions.active.get());
            assertEquals(input.length,length);
            return result;
        });
        assertArrayEquals(input,result.toByteArray());
    }

    @Test void stalledClientsDoNotPinTransactionsOrQueueMoreJobs() throws Exception {
        var transactions=new Transactions();
        var downloads=new ArchiveDownloads(transactions);
        var delivering=new CountDownLatch(2);
        var release=new CountDownLatch(1);
        Callable<Boolean> request=()->{
            downloads.send(out->out.write(65),size->{
                delivering.countDown();
                try { assertTrue(release.await(15,TimeUnit.SECONDS)); }
                catch (InterruptedException e) { throw new IOException(e); }
                return OutputStream.nullOutputStream();
            });
            return true;
        };
        try(var threads=Executors.newVirtualThreadPerTaskExecutor()) {
            var first=threads.submit(request);
            var second=threads.submit(request);
            try {
                assertTrue(delivering.await(10,TimeUnit.SECONDS));
                assertEquals(0,transactions.active.get());
                assertEquals(409,assertThrows(OfficeError.class,request::call).status);
                assertEquals(2,transactions.started.get());
            } finally { release.countDown(); }
            assertTrue(first.get());
            assertTrue(second.get());
        }
        assertTrue(request.call());
    }

    @Test void buildFailureAndClientDisconnectAlwaysReleaseCapacity() throws Exception {
        var transactions=new Transactions();
        var downloads=new ArchiveDownloads(transactions);
        for(int i=0;i<3;i++) {
            assertThrows(OfficeError.class,()->downloads.send(out->{
                out.write(new byte[768*1024]);
                throw new IOException("temporary storage full");
            },size->fail("No partial response should be sent")));
            assertThrows(IOException.class,()->downloads.send(out->out.write(new byte[768*1024]),
                size->new OutputStream() {
                    @Override public void write(int b) throws IOException { throw new IOException("client closed"); }
                }));
        }
        assertEquals(6,transactions.started.get());
        assertEquals(3,transactions.rolledBack.get());
        assertEquals(0,transactions.active.get());
    }
}
