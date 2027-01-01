package cn.campus.office.platform;

import jakarta.servlet.*;
import jakarta.servlet.http.*;
import java.io.IOException;
import java.lang.management.ManagementFactory;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/** Minute buckets only. Never retain paths, identities, request bodies or headers. */
@Component @Profile("local")
final class RuntimeMetrics extends OncePerRequestFilter {
    record Performance(long requests,long serverErrors,Long meanMs,Integer cpuPercent,Integer memoryPercent) {}
    record Forms(long attempts,long invalid) {}
    private static final Pattern SUBMIT=Pattern.compile("/api/v1/(claims|claim-drafts/[0-9]+/submit)");
    private static final class Bucket {
        long minute,calls,errors,elapsed,attempts,invalid;
        Bucket(long minute){this.minute=minute;}
    }
    private final Bucket[] buckets=new Bucket[60];

    @Override protected boolean shouldNotFilter(HttpServletRequest request) {
        String uri=request.getRequestURI();
        return !uri.startsWith("/api/v1/") || uri.equals("/api/v1/status") || uri.equals("/api/v1/admin/runtime-health");
    }
    @Override protected void doFilterInternal(HttpServletRequest request,HttpServletResponse response,FilterChain chain)
            throws IOException,ServletException {
        boolean form="POST".equals(request.getMethod()) && SUBMIT.matcher(request.getRequestURI()).matches();
        long start=System.nanoTime();
        boolean returned=false;
        try {
            chain.doFilter(request,response);
            returned=true;
        } finally {
            observe(System.currentTimeMillis(),TimeUnit.NANOSECONDS.toMillis(System.nanoTime()-start),
                    returned?response.getStatus():500,form);
        }
    }

    synchronized void observe(long stamp,long ms,int status,boolean submit) {
        long minute=stamp/60000;
        int slot=Math.floorMod(minute,buckets.length);
        Bucket b=buckets[slot];
        if(b==null || b.minute!=minute) buckets[slot]=b=new Bucket(minute);
        b.calls++;
        b.elapsed+=Math.max(0,ms);
        if(status>=500) b.errors++;
        // Conflicts, denied access and transport failures are not input rejections.
        if(submit && (status==400 || status>=200 && status<300)) {
            b.attempts++;
            if(status==400)b.invalid++;
        }
    }

    private synchronized Bucket aggregate(long stamp,int window) {
        long end=stamp/60000;
        Bucket total=new Bucket(end);
        for(Bucket b:buckets) if(b!=null && b.minute<=end && b.minute>end-window) {
            total.calls+=b.calls;total.errors+=b.errors;total.elapsed+=b.elapsed;
            total.attempts+=b.attempts;total.invalid+=b.invalid;
        }
        return total;
    }
    Forms forms(long stamp){
        Bucket b=aggregate(stamp,60);
        return new Forms(b.attempts,b.invalid);
    }
    private static Integer percent(double share){
        return share>=0 && share<=1 ? (int)Math.round(share*100) : null;
    }
    Performance performance(long stamp) {
        Bucket b=aggregate(stamp,5);
        Integer cpu=null,memory=null;
        try {
            if(ManagementFactory.getOperatingSystemMXBean() instanceof com.sun.management.OperatingSystemMXBean os) {
                cpu=percent(os.getCpuLoad());
                long capacity=os.getTotalMemorySize(),free=os.getFreeMemorySize();
                if(capacity>0 && free>=0) memory=percent(1.0-(double)free/capacity);
            }
        } catch(RuntimeException ignored) {
            // Restricted hosts may not provide these readings.
        }
        return new Performance(b.calls,b.errors,b.calls==0?null:Math.round((double)b.elapsed/b.calls),cpu,memory);
    }
}
