package cn.campus.office.platform;

import java.io.IOException;
import java.time.Clock;
import java.util.*;
import java.util.concurrent.*;
import static cn.campus.office.platform.OfficeError.*;

/** Single-school, single-JVM ZIP queue. No bearer URLs, persistent jobs or plaintext temp files.
 * The monitor protects ownership transitions only. JDBC, packing and HTTP writes run outside it. */
final class ArchiveExports implements AutoCloseable {
    static final long MAX_FILE=128L*1024*1024;
    static final long READY_MS=300_000;
    private static final long WAIT_MS=600_000;
    private static final int MAX_JOBS=12, PER_USER=3;
    record Owner(long user,String sessionDigest) {}
    record View(UUID job,long claimId,String archiveNo,String state,int ahead,long bytes,long remainingSeconds) {}
    private static final class Job {
        final UUID id=UUID.randomUUID();
        final Owner owner;
        final long claim;
        final String archiveNo;
        ArchiveDownloads.Build build;
        ArchiveDownloads.Prepared file;
        String state="queued";
        volatile long bytes,deadline;
        volatile boolean cancelled;
        Job(Owner owner,long claim,String archiveNo,ArchiveDownloads.Build build,long now) {
            this.owner=owner; this.claim=claim; this.archiveNo=archiveNo; this.build=build;
            deadline=now+WAIT_MS;
        }
    }
    private final ArchiveDownloads downloads;
    private final Map<UUID,Job> jobs=new LinkedHashMap<>();
    private final ScheduledExecutorService worker;
    private final Clock clock;
    private final long maxFile;
    private boolean active,closed;

    ArchiveExports(ArchiveDownloads downloads) {
        this(downloads,Clock.systemUTC(),MAX_FILE,Executors.newSingleThreadScheduledExecutor(
            Thread.ofPlatform().daemon().name("archive-zip-worker").factory()));
    }
    ArchiveExports(ArchiveDownloads downloads,Clock clock,long maxFile,ScheduledExecutorService worker) {
        this.downloads=downloads; this.clock=clock; this.worker=worker; this.maxFile=maxFile;
    }

    synchronized View submit(Owner owner,long claim,String archiveNo,ArchiveDownloads.Build build) {
        expire();
        if(closed)throw conflict("档案导出暂不可用");
        int owned=0;
        for(var job:jobs.values()) {
            if(job.owner.equals(owner) && job.claim==claim)return view(job);
            if(job.owner.user==owner.user)owned++;
        }
        if(owned>=PER_USER)throw conflict("每人最多保留三份导出，请先下载或移除已有任务");
        if(jobs.size()>=MAX_JOBS)throw conflict("档案导出队列已满，请稍后再试");
        var job=new Job(owner,claim,archiveNo,build,clock.millis());
        jobs.put(job.id,job);
        if(worker!=null && !active) {
            active=true;
            worker.scheduleWithFixedDelay(this::tick,0,750,TimeUnit.MILLISECONDS);
        }
        return view(job);
    }

    synchronized List<View> list(Owner owner) {
        expire();
        return jobs.values().stream().filter(j->j.owner.equals(owner)).map(this::view).toList();
    }
    private View view(Job job) {
        int ahead=0;
        if(job.state.equals("queued"))for(var other:jobs.values()) {
            if(other==job)break;
            if(other.state.equals("queued") || other.state.equals("building"))ahead++;
        }
        return new View(job.id,job.claim,job.archiveNo,job.state,ahead,job.bytes,
            Math.max(0,(job.deadline-clock.millis()+999)/1000));
    }
    private Job find(Owner owner,long claim,UUID id) {
        expire();
        var job=jobs.get(id);
        if(job==null || !job.owner.equals(owner) || job.claim!=claim)throw missing();
        return job;
    }
    synchronized void cancel(Owner owner,long claim,UUID id) {
        var job=find(owner,claim,id);
        if(job.state.equals("sending"))throw conflict("档案已开始下载");
        remove(job);
    }
    private void expire() {
        long now=clock.millis();
        for(var job:List.copyOf(jobs.values())) {
            if(!job.state.equals("sending") && job.deadline<=now)remove(job);
        }
    }
    private void remove(Job job) {
        jobs.remove(job.id);
        job.cancelled=true;
        job.build=null;
        if(job.file!=null) {
            job.file.discard();
            job.file=null;
        }
    }

    // One background producer leaves the second slot available to interactive requests.
    // Reserve room for a worst-case file before starting, including in-flight downloads.
    private synchronized Job begin() {
        expire();
        long retained=0;
        Job next=null;
        for(var job:jobs.values()) {
            if(job.state.equals("building"))return null;
            if(job.file!=null)retained+=job.bytes;
            if(next==null && job.state.equals("queued"))next=job;
        }
        if(closed || next==null || retained>maxFile || !downloads.acquire())return null;
        next.state="building";
        return next;
    }
    void tick() {
        var job=begin();
        if(job==null)return;
        ArchiveDownloads.Prepared file=null;
        try {
            ArchiveDownloads.Build build;
            synchronized(this) { build=job.build; job.build=null; }
            if(build==null)return;
            file=downloads.prepare(build,maxFile,n->{
                if(job.cancelled || clock.millis()>=job.deadline)throw conflict("导出任务已取消或过期");
                job.bytes=n;
            });
        } catch(RuntimeException failure) {
            // Never put SQL, storage errors or client-controlled strings into another response.
            System.getLogger(ArchiveExports.class.getName()).log(System.Logger.Level.WARNING,"archive_export_failed");
        } finally {
            synchronized(this) {
                downloads.release();
                if(job.cancelled || clock.millis()>=job.deadline) {
                    if(file!=null)file.discard();
                    remove(job);
                } else {
                    job.file=file;
                    job.state=file==null?"failed":"ready";
                    job.deadline=clock.millis()+READY_MS;
                }
            }
        }
    }

    void take(Owner owner,long claim,UUID id,Runnable authorize,ArchiveDownloads.Delivery delivery) throws IOException {
        Job job;
        synchronized(this) {
            job=find(owner,claim,id);
            if(!job.state.equals("ready"))throw conflict("档案未就绪或已开始下载");
            if(!downloads.acquire())throw conflict("下载繁忙，请稍后重试");
            job.state="sending";
        }
        try {
            authorize.run();
            if(clock.millis()>=job.deadline)throw missing();
            job.file.send(delivery);
        } finally {
            synchronized(this) { remove(job); downloads.release(); }
        }
    }

    @Override public synchronized void close() {
        closed=true;
        if(worker!=null)worker.shutdownNow();
        // A single sender owns a leased file, including disposal after a disconnected response.
        for(var job:List.copyOf(jobs.values()))if(!job.state.equals("sending"))remove(job);
    }
}
