package cn.campus.office.platform;

import java.io.*;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.concurrent.Semaphore;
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

    void send(Build build,Delivery delivery) throws IOException {
        if(!slots.tryAcquire())throw conflict("档案打包繁忙，请稍后再下载");
        try(var staging=new ArchivePageBuffer(2*BLOCK)) {
            var blocks=new Blocks(staging);
            transaction.executeWithoutResult(status->{
                try(var out=new BufferedOutputStream(blocks,BLOCK)) {
                    build.write(out);
                } catch(IOException error) {
                    throw conflict("档案暂存失败，请检查服务临时空间后重试");
                }
            });
            var response=delivery.open(blocks.length);
            for(int i=1;i<=blocks.count;i++) {
                try {
                    response.write(staging.take(i));
                } catch(GeneralSecurityException error) {
                    throw new IOException("档案临时分块校验失败",error);
                }
            }
        } finally {
            slots.release();
        }
    }

    private static final class Blocks extends OutputStream {
        private final ArchivePageBuffer staging;
        private int count;
        private long length;
        Blocks(ArchivePageBuffer staging) { this.staging=staging; }
        @Override public void write(int b) throws IOException {
            write(new byte[]{(byte)b},0,1);
        }
        @Override public void write(byte[] data,int offset,int size) throws IOException {
            if(length+size>MAX_ZIP)throw conflict("整单档案超过下载容量，请分件查阅");
            length+=size;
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
