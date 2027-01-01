package cn.campus.office.platform;

import java.util.Map;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Supplier;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.transaction.TransactionTimedOutException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/** Coalesce concurrent reads only. No retained result, no shared transaction between threads. */
@Component @Profile("local")
final class DashboardReads {
    private final TransactionTemplate read;
    private final AtomicLong generation=new AtomicLong();
    private final Group<Object> homes=new Group<>();
    private final Group<PendingQueue.Page> queues=new Group<>();

    DashboardReads(PlatformTransactionManager manager) {
        read=new TransactionTemplate(manager);
        read.setReadOnly(true);
        read.setTimeout(25);
        read.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
    }
    void changed() { generation.incrementAndGet(); }
    record Key(OfficeSecurity.Ticket actor,Map<String,String> query,long generation) {}
    Object home(OfficeSecurity.Ticket actor,Supplier<Object> fetch) {
        return homes.one(new Key(actor,Map.of(),generation.get()),()->snapshot(fetch));
    }
    <T> T snapshot(Supplier<T> fetch) {
        try { return read.execute(tx->fetch.get()); }
        catch(QueryTimeoutException | TransactionTimedOutException ex) { throw unavailable(); }
    }
    private static OfficeError unavailable() {
        return new OfficeError(503,"列表读取超时，请稍后刷新重试");
    }
    PendingQueue.Page queue(OfficeSecurity.Ticket actor,Map<String,String> query,Supplier<PendingQueue.Page> fetch) {
        return queues.one(new Key(actor,Map.copyOf(query),generation.get()),()->snapshot(fetch));
    }

    // A follower waits outside the JDBC pool. Never join a request from an older
    // session, another role, or a read started before a completed mutation.
    static final class Group<T> {
        private final ConcurrentMap<Key,CompletableFuture<T>> running=new ConcurrentHashMap<>();
        private final long waitMillis;
        Group() { this(12000); }
        Group(long waitMillis) { this.waitMillis=waitMillis; }
        T one(Key key,Supplier<T> fetch) {
            var future=new CompletableFuture<T>();
            var current=running.putIfAbsent(key,future);
            if(current!=null) {
                // Bound the waiting request only. Cancelling/removing the original
                // read here would let retries open more database connections.
                try { return current.get(waitMillis,TimeUnit.MILLISECONDS); }
                catch(TimeoutException ex) { throw unavailable(); }
                catch(InterruptedException ex) {
                    Thread.currentThread().interrupt();
                    throw unavailable();
                } catch(ExecutionException ex) {
                    if(ex.getCause() instanceof RuntimeException cause) throw cause;
                    if(ex.getCause() instanceof Error cause) throw cause;
                    throw new CompletionException(ex.getCause());
                }
            }
            try {
                var data=fetch.get();
                future.complete(data);
                return data;
            } catch(RuntimeException | Error ex) {
                future.completeExceptionally(ex);
                throw ex;
            } finally { running.remove(key,future); }
        }
    }
}
