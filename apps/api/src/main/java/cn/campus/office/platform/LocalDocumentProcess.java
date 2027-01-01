package cn.campus.office.platform;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import org.slf4j.LoggerFactory;

/** Fixed local modules and isolated bounded pipes. Never copy app credentials or log source bytes. */
final class LocalDocumentProcess {
    private static final org.slf4j.Logger LOG=LoggerFactory.getLogger(LocalDocumentProcess.class);
    private static final Semaphore RENDERERS=new Semaphore(3,true);
    private static final Semaphore PREVIEWS=new Semaphore(9);
    static byte[] page(byte[] original,int page) {
        // Opening a five-document claim can start voucher, contract and joint previews together.
        // Bound both the process count and waiting requests, even when the client changes pages.
        if(!PREVIEWS.tryAcquire()) throw new OfficeError(429,"预览繁忙，请稍后重试");
        boolean acquired=false;
        try {
            acquired=RENDERERS.tryAcquire(3,TimeUnit.SECONDS);
            if(!acquired) throw new OfficeError(429,"预览繁忙，请稍后重试");
            byte[] jpeg=run(Mode.PAGE,Integer.toString(page),original).bytes();
            if(jpeg==null || jpeg.length<4 || jpeg[0]!=-1 || jpeg[1]!=-40 || jpeg[jpeg.length-2]!=-1 || jpeg[jpeg.length-1]!=-39)
                throw OfficeError.conflict("无法生成此页预览，请下载原件");
            return jpeg;
        } catch(InterruptedException stopped) {
            Thread.currentThread().interrupt();
            throw OfficeError.conflict("预览已中断");
        } catch(IOException failure) {
            throw OfficeError.conflict("无法生成预览，请下载原件");
        } finally {
            if(acquired) RENDERERS.release();
            PREVIEWS.release();
        }
    }
    // Cache validity follows the packages actually used by the current interpreter.
    static final String OCR_LOCK=File.separatorChar=='\\'?"risk/requirements-ocr-win.lock":"paddle_ocr/requirements.lock";
    private static final Path PYTHON=pythonPath(System.getenv("CAMPUS_OCR_PYTHON"),File.separatorChar=='\\');
    private static final Path RUNTIME=absolute(System.getenv("CAMPUS_OCR_RUNTIME"),".local/ocr-runtime");
    static final int MAX_CONCURRENCY=Integer.parseInt(System.getenv().getOrDefault("CAMPUS_OCR_MAX_CONCURRENCY","5"));
    private static final boolean REUSE_MODEL=Boolean.parseBoolean(System.getenv().getOrDefault("CAMPUS_OCR_REUSE_MODEL","true"));
    private static final class Finance {
        static final FinanceProcesses PROCESSES=new FinanceProcesses(30_000);
        static { Runtime.getRuntime().addShutdownHook(new Thread(PROCESSES::close,"finance-ocr-shutdown")); }
    }
    private static final Slots SLOTS=new Slots(MAX_CONCURRENCY);
    static Path pythonPath(String configured,boolean windows) {
        return absolute(configured,windows?".local/ocr-venv/Scripts/python.exe":".local/ocr-venv/bin/python3");
    }
    private static Path absolute(String configured,String fallback) {
        if(configured==null || configured.isBlank()) return Path.of(fallback).toAbsolutePath();
        var path=Path.of(configured);
        if(!path.isAbsolute()) throw new IllegalArgumentException("OCR 路径必须为绝对路径");
        return path;
    }
    // Admission precedes DB claims. Never block a scheduler thread waiting for a long OCR job.
    // Keep a queue's place across polls so short, frequently polled jobs cannot starve other work.
    enum Queue { VOUCHER, IMAGE, PREVIEW_CONTRACT, FINANCE, CONTRACT, JOINT }
    static final class Slots {
        private final Map<Queue,Long> waiting=new LinkedHashMap<>();
        private int available;
        Slots(int count) {
            if(count<1 || count>5) throw new IllegalArgumentException("CAMPUS_OCR_MAX_CONCURRENCY 必须为 1 到 5");
            available=count;
        }
        synchronized boolean enter(Queue queue) {
            long now=System.nanoTime();
            waiting.values().removeIf(last->now-last>TimeUnit.SECONDS.toNanos(5));
            waiting.put(queue,now);
            if(available==0 || waiting.keySet().iterator().next()!=queue) return false;
            waiting.remove(queue);
            available--;
            return true;
        }
        void poll(Queue queue,Runnable job) {
            if(!enter(queue)) return;
            try { job.run(); } finally { synchronized(this) { available++; } }
        }
    }
    static void poll(Queue queue,Runnable job) { SLOTS.poll(queue,job); }

    enum Mode { FINANCE, CONTRACT, PAGE, ARCHIVE, JOINT, PROBE }

    static List<byte[]> archivePages(byte[] original,int first,int count) {
        if(count<1 || count>6 || first<1 || first+count-1>30) throw OfficeError.invalid("归档页码超出范围");
        boolean acquired=false;
        var empty=Collections.<byte[]>nCopies(count,null);
        try {
            acquired=RENDERERS.tryAcquire(5,TimeUnit.SECONDS);
            if(!acquired) throw OfficeError.conflict("归档预览繁忙，请稍后重新审批");
            var data=run(Mode.ARCHIVE,"archive:"+first+":"+count,original).bytes();
            if(data==null) return empty;
            var pages=new ArrayList<byte[]>();
            try(var input=new DataInputStream(new ByteArrayInputStream(data))) {
                for(int i=0;i<count;i++) {
                    int size=input.readInt();
                    if(size<0 || size>5*1024*1024 || size>input.available()) return empty;
                    var jpeg=input.readNBytes(size);
                    pages.add(size>=4 && jpeg[0]==-1 && jpeg[1]==-40 && jpeg[size-2]==-1 && jpeg[size-1]==-39?jpeg:null);
                }
                return input.available()==0?pages:empty;
            }
        } catch(InterruptedException stopped) {
            Thread.currentThread().interrupt();
            throw OfficeError.conflict("归档已中断，请重新审批");
        } catch(IOException failure) {
            return empty;
        } finally {
            if(acquired) RENDERERS.release();
        }
    }
    static boolean healthy() {
        try {
            return !"unavailable".equals(PreflightEngine.version())
                && Arrays.equals(run(Mode.PROBE,"check",new byte[0]).bytes(),new byte[]{'o','k'});
        } catch(InterruptedException stopped) {
            Thread.currentThread().interrupt();
        } catch(IOException unavailable) {
            // The health reporter emits the alert, without paths or subprocess output.
        }
        return false;
    }
    record Response(byte[] bytes,String error) {
        static Response failed(String error) { return new Response(null,error); }
    }
    static Response failed(Mode mode,String code,String reason) {
        if(mode!=Mode.PROBE) LOG.warn("event=document_worker_failure mode={} code={} reason={}",mode,code,reason);
        return Response.failed(code);
    }
    static Response run(Mode mode,String argument,byte[] payload) throws IOException,InterruptedException {
        if(!Files.isRegularFile(PYTHON) || !Files.isExecutable(PYTHON))
            return failed(mode,"unavailable","python_missing_or_not_executable");
        int limit=switch(mode) { case PROBE->64; case PAGE->5*1024*1024; case ARCHIVE->6*(4+5*1024*1024); default->2*1024*1024; };
        int timeout=switch(mode) { case FINANCE->105; case CONTRACT,JOINT->300; case PAGE,ARCHIVE->15; case PROBE->6; };
        var module=switch(mode) {
            case FINANCE -> "services.risk.finance_pair";
            case JOINT -> "services.risk.joint_worker";
            case PROBE -> "services.risk.runtime_probe";
            default -> "services.risk.contract_worker";
        };
        boolean batch=mode==Mode.FINANCE && REUSE_MODEL && Set.of("invoice","receipt","voucher").contains(argument)
            && payload.length>=12 && payload.length<=5*1024*1024 && !"unavailable".equals(PreflightEngine.version());
        var builder=new ProcessBuilder(PYTHON.toString(),"-B","-m",module,batch?"--batch":argument);
        builder.redirectError(ProcessBuilder.Redirect.DISCARD);
        var env=builder.environment();
        env.keySet().removeIf(k->!Set.of("SYSTEMROOT","WINDIR","USERPROFILE","TEMP","TMP","LOCALAPPDATA","APPDATA",
            "PROGRAMDATA","PATH","PATHEXT","SYSTEMDRIVE","PROCESSOR_ARCHITECTURE","NUMBER_OF_PROCESSORS","COMSPEC",
            "PROGRAMFILES","PROGRAMFILES(X86)","HOMEDRIVE","HOMEPATH","HOME","LANG","LC_ALL","TMPDIR").contains(k.toUpperCase(Locale.ROOT)));
        env.put("PYTHONUTF8","1");
        env.put("PYTHONNOUSERSITE","1");
        env.put("CAMPUS_OCR_RUNTIME",RUNTIME.toString());
        if(batch) return Finance.PROCESSES.run(builder::start,argument,payload,limit,TimeUnit.SECONDS.toMillis(timeout));
        Process process;
        try { process=builder.start(); }
        catch(IOException launch) { return failed(mode,"unavailable","launch_failed"); }
        try(var io=Executors.newVirtualThreadPerTaskExecutor()) {
            var input=io.submit(()->{
                try(var destination=process.getOutputStream()) { destination.write(payload); }
                return true;
            });
            var output=io.submit(()->{
                try(var source=process.getInputStream()) { return source.readNBytes(limit+1); }
            });
            try {
                if(!process.waitFor(timeout,TimeUnit.SECONDS)) return failed(mode,"timeout","deadline");
                if(process.exitValue()!=0) return failed(mode,"unavailable","exit_"+process.exitValue());
                input.get(2,TimeUnit.SECONDS);
                var bytes=output.get(2,TimeUnit.SECONDS);
                if(bytes.length>limit) return failed(mode,"document_too_large","output_limit");
                return new Response(bytes,null);
            } catch(TimeoutException | ExecutionException invalid) {
                return failed(mode,"recognition_failed","pipe_io");
            } finally {
                stop(process);
            }
        }
    }
    static void stop(Process process) {
        if(process.isAlive()) {
            process.descendants().forEach(ProcessHandle::destroyForcibly);
            process.destroyForcibly();
        }
    }
}
