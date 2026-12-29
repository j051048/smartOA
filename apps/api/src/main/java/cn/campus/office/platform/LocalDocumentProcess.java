package cn.campus.office.platform;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;

/** Fixed local modules and isolated bounded pipes. Never copy app credentials or log source bytes. */
final class LocalDocumentProcess {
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
    private static final Path PYTHON=Path.of(".local","ocr-venv","Scripts","python.exe").toAbsolutePath();
    enum Mode { FINANCE, CONTRACT, PAGE, JOINT }
    record Response(byte[] bytes,String error) {
        static Response failed(String error) { return new Response(null,error); }
    }
    static Response run(Mode mode,String argument,byte[] payload) throws IOException,InterruptedException {
        if(!Files.isRegularFile(PYTHON)) return Response.failed("unavailable");
        int limit=mode==Mode.PAGE?5*1024*1024:2*1024*1024;
        int timeout=switch(mode) { case FINANCE->105; case CONTRACT,JOINT->300; case PAGE->15; };
        var module=switch(mode) {
            case FINANCE -> "services.risk.finance_pair";
            case JOINT -> "services.risk.joint_worker";
            default -> "services.risk.contract_worker";
        };
        var builder=new ProcessBuilder(PYTHON.toString(),"-B","-m",module,argument);
        builder.redirectError(ProcessBuilder.Redirect.DISCARD);
        var env=builder.environment();
        env.keySet().removeIf(k->!Set.of("SYSTEMROOT","WINDIR","USERPROFILE","TEMP","TMP","LOCALAPPDATA","APPDATA",
            "PROGRAMDATA","PATH","PATHEXT","SYSTEMDRIVE","PROCESSOR_ARCHITECTURE","NUMBER_OF_PROCESSORS","COMSPEC",
            "PROGRAMFILES","PROGRAMFILES(X86)","HOMEDRIVE","HOMEPATH").contains(k.toUpperCase(Locale.ROOT)));
        env.put("PYTHONUTF8","1");
        env.put("PYTHONNOUSERSITE","1");
        var process=builder.start();
        try(var io=Executors.newVirtualThreadPerTaskExecutor()) {
            var input=io.submit(()->{
                try(var destination=process.getOutputStream()) { destination.write(payload); }
                return true;
            });
            var output=io.submit(()->{
                try(var source=process.getInputStream()) { return source.readNBytes(limit+1); }
            });
            try {
                if(!process.waitFor(timeout,TimeUnit.SECONDS)) return Response.failed("timeout");
                if(process.exitValue()!=0) return Response.failed("unavailable");
                input.get(2,TimeUnit.SECONDS);
                var bytes=output.get(2,TimeUnit.SECONDS);
                if(bytes.length>limit) return Response.failed("document_too_large");
                return new Response(bytes,null);
            } catch(TimeoutException | ExecutionException invalid) {
                return Response.failed("recognition_failed");
            } finally {
                if(process.isAlive()) {
                    process.descendants().forEach(ProcessHandle::destroyForcibly);
                    process.destroyForcibly();
                }
            }
        }
    }
}
