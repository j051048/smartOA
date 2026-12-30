package cn.campus.office.ai;

import java.time.Duration;
import java.util.List;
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
    static final List<String> SLOTS = List.of("default", "a", "b", "c");
    static final int MAX_INPUT = 16_384, MAX_OUTPUT = 512;
    public record Slot(String code, String host, String model, boolean configured) {}
    private static final Request PROBE = new Request(Task.CLAIM_GUIDE, Map.of(Field.CATEGORY, Fact.REQUIRED),
            Map.of(Field.CATEGORY, List.of("procurement")));
    public enum Status { OK, DISABLED, WRONG_CONTEXT, BUSY, TIMEOUT, UNAVAILABLE, INVALID }
    public record Result(Status status, Map<Field, Advice> advice, int inputTokens, int outputTokens) {
        public String source() { return status == Status.OK ? "llm" : "rule"; }
    }
    private final ObjectProvider<CampusAiProvider> providers;
    private final Duration timeout;
    private final Semaphore slots;
    private final int concurrency;
    private final boolean enabled;
    private final boolean company;

    /** Identity and signed tariffs of the existing school points event. Pinned for both attempts. */
    public record Charge(String schoolCode,String month,String serial,long requestId,String scene,
                         long inputPrice,long outputPrice) {
        public Charge {
            if(!schoolCode.matches("[a-z][a-z0-9_]{2,31}") || !month.matches("20[2-9][0-9]-(0[1-9]|1[0-2])")
                    || !serial.matches("[a-zA-Z0-9_-]{3,64}") || requestId<=0
                    || inputPrice<0 || outputPrice<0 || inputPrice>1000000 || outputPrice>1000000)
                throw new IllegalArgumentException("Invalid company points reference");
        }
        boolean matches(Request r) {
            return scene.equals(switch(r.task()) {
                case CLAIM_GUIDE -> "guide";
                case CONTRACT -> "contract";
                case INVOICE,RECEIPT -> "voucher";
                case SUPPLEMENT -> "supplement";
            });
        }
        String points(int input,int output) {
            return java.math.BigDecimal.valueOf(inputPrice*input+outputPrice*output,6).stripTrailingZeros().toPlainString();
        }
    }

    public CampusAiGateway(Environment env, ObjectProvider<CampusAiProvider> providers) {
        this.providers = providers;
        company = env.matchesProfiles("school");
        int seconds = bounded(env.getProperty("CAMPUS_AI_TIMEOUT_SECONDS", "60"), 120);
        concurrency = bounded(env.getProperty("CAMPUS_AI_MAX_CONCURRENCY", "2"), 8);
        enabled = !env.matchesProfiles("demo") && "1".equals(env.getProperty("CAMPUS_AI_ENABLED"))
                && seconds > 0 && concurrency > 0;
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
    public boolean companyManaged() { return company; }
    public int maxConcurrency() { return concurrency; }
    public static boolean trustedEvidence(Request input) { return OpenAiCampusProvider.acceptsSignals(input); }

    private CampusAiProvider provider() {
        if (!enabled) return null;
        try {
            return providers.getIfUnique();
        } catch (RuntimeException unavailable) {
            return null;
        }
    }

    public List<Slot> slots() {
        var provider = provider();
        return SLOTS.stream().map(code -> provider instanceof Routed routed ? routed.slot(code)
                : new Slot(code, "", "", false)).toList();
    }

    public List<String> models(String code) {
        if (code == null || !SLOTS.contains(code)) return List.of();
        return provider() instanceof Routed routed ? routed.models(code) : List.of();
    }

    private static boolean legacy(String slot, String model) {
        return "default".equals(slot) && (model == null || model.isEmpty());
    }

    public boolean available() { return available("default", ""); }

    public boolean available(String slot, String model) {
        if (slot == null || !SLOTS.contains(slot)) return false;
        try {
            var provider = provider();
            return provider instanceof Routed routed ? routed.available(slot, model)
                    : provider != null && legacy(slot, model) && provider.available();
        } catch (RuntimeException unavailable) {
            return false;
        }
    }

    public Result probe(String slot, String model) {
        return dispatch(slot, model, PROBE, Duration.ofSeconds(Math.min(8, timeout.toSeconds())));
    }
    public Result suggest(Request request) { return suggest("default", "", request); }

    public Result suggest(String slot, String model, Request request) {
        return dispatch(slot, model, request, timeout);
    }

    private Result dispatch(String slot, String model, Request request, Duration deadline) {
        return dispatch(slot,model,request,deadline,null);
    }

    public Result suggest(Charge charge,Request request) {
        return dispatch("default","company",request,timeout,charge);
    }

    private Result dispatch(String slot,String model,Request request,Duration deadline,Charge charge) {
        if (!enabled) return fallback(Status.DISABLED);
        if (company!=(charge!=null)) return fallback(Status.DISABLED);
        if (request == null || slot == null || !SLOTS.contains(slot)) return fallback(Status.INVALID);
        if (TransactionSynchronizationManager.isActualTransactionActive()
                || RequestContextHolder.getRequestAttributes() != null) return fallback(Status.WRONG_CONTEXT);
        if (!slots.tryAcquire()) return fallback(Status.BUSY);
        var call = new FutureTask<>(() -> {
            var provider = provider();
            if (provider == null) return fallback(Status.UNAVAILABLE);
            Proposal answer;
            try {
                if (company) {
                    if (!(provider instanceof OpenAiCampusProvider client)) return fallback(Status.DISABLED);
                    answer = client.suggestCompany(charge,request,deadline);
                }
                else if (provider instanceof Routed routed) answer = routed.suggest(slot, model, request, deadline);
                else if (legacy(slot, model)) answer = provider.suggest(request, deadline);
                else return fallback(Status.INVALID);
            } catch (InvalidAdvice rejected) {
                if (rejected.inputTokens < 1 || rejected.inputTokens > MAX_INPUT
                        || rejected.outputTokens < 1 || rejected.outputTokens > MAX_OUTPUT) return fallback(Status.INVALID);
                return new Result(Status.INVALID, Map.of(), rejected.inputTokens, rejected.outputTokens);
            } catch (java.net.http.HttpTimeoutException | TimeoutException late) {
                return fallback(Status.TIMEOUT);
            } catch (RejectedExecutionException unavailable) {
                return fallback(Status.BUSY);
            }
            if (answer == null || answer.advice().isEmpty()
                    || !request.facts().keySet().containsAll(answer.advice().keySet())
                    || !answer.advice().values().stream().allMatch(Advice.class::isInstance)
                    || !answer.advice().entrySet().stream().allMatch(e -> request.allows(e.getKey(), e.getValue()))
                    || answer.inputTokens() < 0 || answer.inputTokens() > MAX_INPUT
                    || answer.outputTokens() < 0 || answer.outputTokens() > MAX_OUTPUT) return fallback(Status.INVALID);
            return new Result(Status.OK, answer.advice(), answer.inputTokens(), answer.outputTokens());
        });
        Thread worker;
        try {
            // Only the worker releases its slot, even when cancellation precedes call.run().
            worker = Thread.startVirtualThread(() -> {
                try { call.run(); } finally { slots.release(); }
            });
        } catch (RuntimeException e) {
            slots.release();
            return fallback(Status.UNAVAILABLE);
        }
        try {
            // FutureTask publishes its result before the worker's finally block. Joining the
            // worker ensures a completed request has returned its permit before we reply.
            if (!worker.join(deadline)) {
                call.cancel(true);
                return fallback(Status.TIMEOUT);
            }
            return call.get();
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
