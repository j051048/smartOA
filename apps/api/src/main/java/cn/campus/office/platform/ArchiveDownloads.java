package cn.campus.office.platform;

import java.io.*;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.concurrent.Semaphore;
import java.util.function.LongConsumer;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import static cn.campus.office.platform.OfficeError.conflict;

/** Build from one snapshot, then release school locks and JDBC before waiting for the client. */
final class ArchiveDownloads {
    private static final int BLOCK=256*1024;
    // The offline verifier accepts 1 GiB of contents. Allow room for ZIP headers and deflate overhead.
    private static final long MAX_ZIP=1024L*1024*1040;
    private final Semaphore slots=new Semaphore(2);
    private final TransactionTemplate transaction;

    ArchiveDownloads(PlatformTransactionManager manager) {
        transaction=new TransactionTemplate(manager);
        transaction.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
    }

    interface Build { void write(OutputStream stream) throws IOException; }
    interface Delivery { OutputStream open(long length) throws IOException; }

    boolean acquire() { return slots.tryAcquire(); }
    void release() { slots.release(); }

    void send(Build build,Delivery delivery) throws IOException {
        if(!acquire())throw conflict("档案打包繁忙，请稍后再下载");
        try {
            var file=prepare(build,MAX_ZIP,null);
            try { file.send(delivery); }
            finally { file.discard(); }
        } finally {
            release();
        }
    }

    // Both synchronous requests and background jobs require a slot. Queue files
    // use encrypted spill from the first byte, including their manifest.
    Prepared prepare(Build build,long limit,LongConsumer progress) {
        var blocks=new Prepared(limit,progress);
        try {
            transaction.executeWithoutResult(status->{
                try(var out=new BufferedOutputStream(blocks,BLOCK)) {
                    build.write(out);
                } catch(IOException error) {
                    throw conflict("档案暂存失败，请检查服务临时空间后重试");
                }
            });
            return blocks;
        } catch(RuntimeException | Error failure) {
            blocks.discard();
            throw failure;
        }
    }

    static final class Prepared extends OutputStream {
        private final ArchivePageBuffer staging;
        private final long limit;
        private final LongConsumer progress;
        private int count;
        private long length;
        Prepared(long limit,LongConsumer progress) {
            this.staging=new ArchivePageBuffer(progress==null?2*BLOCK:0);
            this.limit=limit;
            this.progress=progress;
        }
        // The producing OutputStream is closed by the builder before delivery.
        // Release storage separately, exactly once, when its consumer finishes.
        void discard() {
            try { staging.close(); }
            catch(IOException error) {
                System.getLogger(Prepared.class.getName()).log(System.Logger.Level.WARNING,"archive_stage_close_failed");
            }
        }
        void send(Delivery delivery) throws IOException {
            var response=delivery.open(length);
            for(int i=1;i<=count;i++) {
                try {
                    response.write(staging.take(i));
                } catch(GeneralSecurityException error) {
                    throw new IOException("档案临时分块校验失败",error);
                }
            }
        }
        @Override public void write(int b) throws IOException {
            write(new byte[]{(byte)b},0,1);
        }
        @Override public void write(byte[] data,int offset,int size) throws IOException {
            if(length+size>limit)throw conflict(progress==null ? "整单档案超过下载容量，请分件查阅" : "档案超过后台容量，请直接下载或分件查阅");
            length+=size;
            if(progress!=null)progress.accept(length);
            while(size>0) {
                int n=Math.min(size,BLOCK);
                try {
                    staging.add(++count,Arrays.copyOfRange(data,offset,offset+n));
                } catch(GeneralSecurityException error) {
                    throw new IOException(error);
                }
                offset+=n;
                size-=n;
            }
        }
    }
}
