package cn.campus.office.platform;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import cn.campus.office.platform.LocalDocumentProcess.Response;
import static cn.campus.office.platform.LocalDocumentProcess.Mode.FINANCE;
import static cn.campus.office.platform.LocalDocumentProcess.failed;

/** One idle model per school JVM. A busy model never serializes concurrent OCR slots.
 * No evidence, user identity, file path or request bytes are retained by this pool. */
final class FinanceProcesses implements AutoCloseable {
    interface Start { Process launch() throws IOException; }
    private record Frame(byte[] bytes,boolean warm) {}
    private final long idleMillis;
    private final Set<Process> live=ConcurrentHashMap.newKeySet();
    private volatile boolean closed;
    private Process idle;
    private Thread expiry;

    FinanceProcesses(long idleMillis) { this.idleMillis=idleMillis; }

    private synchronized Process take() {
        if(idle==null) return null;
        var worker=idle;
        idle=null;
        expiry.interrupt();
        expiry=null;
        if(worker.isAlive()) return worker;
        live.remove(worker);
        return null;
    }

    private synchronized boolean park(Process worker) {
        if(closed || idle!=null || !worker.isAlive()) return false;
        idle=worker;
        expiry=Thread.startVirtualThread(()->{
            try { Thread.sleep(idleMillis); }
            catch(InterruptedException taken) { return; }
            synchronized(this) {
                if(expiry!=Thread.currentThread()) return;
                idle=null;
                expiry=null;
            }
            discard(worker);
        });
        return true;
    }

    private void discard(Process worker) {
        if(live.remove(worker)) LocalDocumentProcess.stop(worker);
    }

    @Override public synchronized void close() {
        closed=true;
        if(expiry!=null) expiry.interrupt();
        idle=null;
        expiry=null;
        live.forEach(this::discard);
    }

    Response run(Start start,String code,byte[] payload,int limit,long timeoutMillis) throws InterruptedException {
        long deadline=System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(timeoutMillis);
        try(var io=Executors.newVirtualThreadPerTaskExecutor()) {
            Process borrowed=take();
            while(!closed) {
                Process worker;
                if(borrowed!=null) worker=borrowed;
                else {
                    try { worker=start.launch(); }
                    catch(IOException unavailable) { return failed(FINANCE,"unavailable","launch_failed"); }
                    live.add(worker);
                }
                boolean retained=false;
                try {
                    if(closed) break;
                    var reply=io.submit(()->exchange(worker,code,payload,limit));
                    var frame=reply.get(deadline-System.nanoTime(),TimeUnit.NANOSECONDS);
                    retained=frame.warm && park(worker);
                    return new Response(frame.bytes,null);
                } catch(TimeoutException timeout) {
                    return failed(FINANCE,"timeout","deadline");
                } catch(ExecutionException error) {
                    // A previously idle child may have exited. Only retry a broken pipe,
                    // once, within the original deadline. Never retry an invalid frame.
                    if(borrowed==null || !(error.getCause() instanceof IOException) || System.nanoTime()>=deadline)
                        return failed(FINANCE,"recognition_failed","pipe_io");
                    borrowed=null;
                } finally {
                    if(!retained) discard(worker);
                }
            }
        }
        return failed(FINANCE,"unavailable","shutdown");
    }

    // One request in flight per pipe. Bind even the fallback (no joint evidence) to its source.
    private static Frame exchange(Process worker,String code,byte[] payload,int limit) throws IOException {
        var output=new DataOutputStream(worker.getOutputStream());
        var name=code.getBytes(StandardCharsets.US_ASCII);
        output.writeInt(payload.length);
        output.writeByte(name.length);
        output.write(name);
        output.write(payload);
        output.flush();
        var input=new DataInputStream(worker.getInputStream());
        int size=input.readInt(), warm=input.readUnsignedByte();
        if(size<2 || size>limit || warm>1) throw new IllegalStateException("invalid response header");
        byte[] digest=new byte[32];
        input.readFully(digest);
        if(!Arrays.equals(digest,OfficeStore.digest(payload))) throw new IllegalStateException("source mismatch");
        byte[] bytes=new byte[size];
        input.readFully(bytes);
        return new Frame(bytes,warm==1);
    }
}
