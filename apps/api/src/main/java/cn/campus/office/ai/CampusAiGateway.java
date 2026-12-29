package cn.campus.office.ai;

import java.time.Duration;
import java.util.Map;
import java.util.concurrent.*;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.context.request.RequestContextHolder;

import static cn.campus.office.ai.CampusAiProvider.*;

/** For background jobs only. Every fallback leaves local rules and human review in charge. */
@Service
public final class CampusAiGateway {
    public enum Status { OK, DISABLED, WRONG_CONTEXT, BUSY, TIMEOUT, UNAVAILABLE, INVALID }
    public record Result(Status status, Map<Field, Advice> advice, int inputTokens, int outputTokens) {
        public String source() { return status == Status.OK ? "llm" : "rule"; }
    }
    private final ObjectProvider<CampusAiProvider> providers;
    private final Duration timeout;
    private final Semaphore slots;
    private final int concurrency;
    private final boolean enabled;

    public CampusAiGateway(Environment env, ObjectProvider<CampusAiProvider> providers) {
        this.providers = providers;
        int seconds = bounded(env.getProperty("CAMPUS_AI_TIMEOUT_SECONDS", "60"), 120);
        concurrency = bounded(env.getProperty("CAMPUS_AI_MAX_CONCURRENCY", "2"), 8);
        enabled = "1".equals(env.getProperty("CAMPUS_AI_ENABLED")) && seconds > 0 && concurrency > 0;
        timeout = Duration.ofSeconds(seconds);
        slots = new Semaphore(concurrency);
    }

    private static int bounded(String value, int limit) {
        if (!value.matches("[1-9][0-9]{0,2}")) return 0;
        int number = Integer.parseInt(value);
        return number <= limit ? number : 0;
    }

    private static Result fallback(Status status) { return new Result(status, Map.of(), 0, 0); }

    public boolean enabled() { return enabled; }
    public int maxConcurrency() { return concurrency; }

    public boolean available() {
        if (!enabled) return false;
        try {
            var provider = providers.getIfUnique();
            return provider != null && provider.available();
        } catch (RuntimeException unavailable) {
            return false;
        }
    }

    public Result suggest(Request request) {
        if (!enabled) return fallback(Status.DISABLED);
        if (request == null) return fallback(Status.INVALID);
        if (TransactionSynchronizationManager.isActualTransactionActive()
                || RequestContextHolder.getRequestAttributes() != null) return fallback(Status.WRONG_CONTEXT);
        if (!slots.tryAcquire()) return fallback(Status.BUSY);
        var call = new FutureTask<>(() -> {
            var provider = providers.getIfUnique();
            if (provider == null) return fallback(Status.UNAVAILABLE);
            Proposal answer;
            try {
                answer = provider.suggest(request, timeout);
            } catch (java.net.http.HttpTimeoutException | TimeoutException late) {
                return fallback(Status.TIMEOUT);
            } catch (RejectedExecutionException unavailable) {
                return fallback(Status.BUSY);
            }
            if (answer == null || answer.advice().isEmpty()
                    || !request.facts().keySet().containsAll(answer.advice().keySet())
                    || !answer.advice().values().stream().allMatch(Advice.class::isInstance)
                    || !answer.advice().entrySet().stream().allMatch(e -> request.allows(e.getKey(), e.getValue()))
                    || answer.inputTokens() < 0 || answer.inputTokens() > 1_000_000
                    || answer.outputTokens() < 0 || answer.outputTokens() > 16_384) return fallback(Status.INVALID);
            return new Result(Status.OK, answer.advice(), answer.inputTokens(), answer.outputTokens());
        });
        try {
            // Keep the slot until the adapter really stops, even if it ignores cancellation.
            Thread.startVirtualThread(() -> {
                try { call.run(); } finally { slots.release(); }
            });
        } catch (RuntimeException e) {
            slots.release();
            return fallback(Status.UNAVAILABLE);
        }
        try {
            return call.get(timeout.toMillis(), TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            call.cancel(true);
            return fallback(Status.TIMEOUT);
        } catch (InterruptedException e) {
            call.cancel(true);
            Thread.currentThread().interrupt();
            return fallback(Status.UNAVAILABLE);
        } catch (ExecutionException e) {
            // Transport errors may include keys, provider payloads or original text. Do not log them.
            return fallback(Status.UNAVAILABLE);
        }
    }
}
