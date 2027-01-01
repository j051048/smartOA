package cn.campus.office.platform;

import java.util.Map;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Supplier;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;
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
        read.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
    }
    void changed() { generation.incrementAndGet(); }
    record Key(OfficeSecurity.Ticket actor,Map<String,String> query,long generation) {}
    Object home(OfficeSecurity.Ticket actor,Supplier<Object> fetch) {
        return homes.one(new Key(actor,Map.of(),generation.get()),()->snapshot(fetch));
    }
    <T> T snapshot(Supplier<T> fetch) { return read.execute(tx->fetch.get()); }
    PendingQueue.Page queue(OfficeSecurity.Ticket actor,Map<String,String> query,Supplier<PendingQueue.Page> fetch) {
        return queues.one(new Key(actor,Map.copyOf(query),generation.get()),()->snapshot(fetch));
    }

    // A follower waits outside the JDBC pool. Never join a request from an older
    // session, another role, or a read started before a completed mutation.
    static final class Group<T> {
        private final ConcurrentMap<Key,CompletableFuture<T>> running=new ConcurrentHashMap<>();
        T one(Key key,Supplier<T> fetch) {
            var future=new CompletableFuture<T>();
            var current=running.putIfAbsent(key,future);
            if(current!=null) {
                try { return current.join(); }
                catch(CompletionException e) {
                    if(e.getCause() instanceof RuntimeException cause) throw cause;
                    throw e;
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
