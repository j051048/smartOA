package cn.campus.office.ai;

import java.time.Duration;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.support.DefaultListableBeanFactory;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import static cn.campus.office.ai.CampusAiGateway.Status.*;
import static cn.campus.office.ai.CampusAiProvider.*;
import static org.junit.jupiter.api.Assertions.*;

class CampusAiGatewayTest {
    private static final Request INPUT = new Request(Task.INVOICE, Map.of(Field.AMOUNT, Fact.CONFLICT));
    private static final Map<Field,Advice> HINT = Map.of(Field.AMOUNT, Advice.COMPARE_ORIGINAL);
    private static MockEnvironment enabled() { return new MockEnvironment().withProperty("CAMPUS_AI_ENABLED", "1"); }
    private static CampusAiGateway gateway(MockEnvironment env, CampusAiProvider provider) {
        var factory = new DefaultListableBeanFactory();
        if (provider != null) factory.registerSingleton("fake", provider);
        return new CampusAiGateway(env, factory.getBeanProvider(CampusAiProvider.class));
    }
    private static void fallback(CampusAiGateway.Status status, CampusAiGateway.Result result) {
        assertEquals(status, result.status());
        assertEquals("rule", result.source());
        assertTrue(result.advice().isEmpty());
        assertEquals(0, result.inputTokens());
        assertEquals(0, result.outputTokens());
    }

    @Test void defaultOffMissingProviderAndTransactionNeverCallModel() {
        var called = new AtomicBoolean();
        CampusAiProvider fake = (r,t) -> { called.set(true); return null; };
        fallback(DISABLED, gateway(new MockEnvironment(), fake).suggest(INPUT));
        fallback(DISABLED, gateway(enabled().withProperty("CAMPUS_AI_TIMEOUT_SECONDS", "invalid"), fake).suggest(INPUT));
        fallback(UNAVAILABLE, gateway(enabled(), null).suggest(INPUT));
        TransactionSynchronizationManager.setActualTransactionActive(true);
        try { fallback(WRONG_CONTEXT, gateway(enabled(), fake).suggest(INPUT)); }
        finally { TransactionSynchronizationManager.setActualTransactionActive(false); }
        assertFalse(called.get());
    }

    @Test void onlyRequestedFieldsAndBoundedUsageAccepted() {
        var result = gateway(enabled(), (r,t) -> {
            assertEquals(Duration.ofSeconds(60), t);
            assertEquals(INPUT, r);
            assertTrue(Thread.currentThread().isVirtual());
            return new Proposal(HINT, 12, 3);
        }).suggest(INPUT);
        assertEquals(new CampusAiGateway.Result(OK, HINT, 12, 3), result);
        assertEquals("llm", result.source());
        assertThrows(UnsupportedOperationException.class, () -> result.advice().clear());
        for (var bad : new Proposal[]{null, new Proposal(Map.of(), 1, 1),
                new Proposal(Map.of(Field.PARTY, Advice.CONFIRM), 1, 1),
                new Proposal(HINT, -1, 0), new Proposal(HINT, 1, 16_385),
                new Proposal(HINT, 16_385, 1), new Proposal(HINT, 1, 513)}) {
            fallback(INVALID, gateway(enabled(), (r,t) -> bad).suggest(INPUT));
        }
        for (var bad : new InvalidAdvice[]{new InvalidAdvice(16_385, 1), new InvalidAdvice(1, 513),
                new InvalidAdvice(0, 11), new InvalidAdvice(137, -1)}) {
            fallback(INVALID, gateway(enabled(), (r,t) -> { throw bad; }).suggest(INPUT));
        }
    }

    @Test @ExtendWith(OutputCaptureExtension.class)
    void transportErrorsCannotLeakDiagnostics(CapturedOutput log) {
        var result = gateway(enabled(), (r,t) -> { throw new Exception("SECRET_TEST_PAYLOAD"); }).suggest(INPUT);
        fallback(UNAVAILABLE, result);
        assertFalse((log.getAll() + result).contains("SECRET_TEST_PAYLOAD"));
    }

    @Test void stalledProviderTimesOutAndKeepsItsSlotUntilStopped() throws Exception {
        var interrupted = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var gateway = gateway(enabled().withProperty("CAMPUS_AI_TIMEOUT_SECONDS", "1")
                .withProperty("CAMPUS_AI_MAX_CONCURRENCY", "1"), (r,t) -> {
            try { release.await(5, TimeUnit.SECONDS); }
            catch (InterruptedException e) { interrupted.countDown(); release.await(5, TimeUnit.SECONDS); }
            return new Proposal(HINT, 1, 1);
        });
        try {
            fallback(TIMEOUT, gateway.suggest(INPUT));
            assertTrue(interrupted.await(2, TimeUnit.SECONDS));
            fallback(BUSY, gateway.suggest(INPUT));
        } finally { release.countDown(); }
    }
}
