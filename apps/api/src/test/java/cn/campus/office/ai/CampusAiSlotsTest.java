package cn.campus.office.ai;

import java.net.http.HttpRequest;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.LongSupplier;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.support.DefaultListableBeanFactory;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import tools.jackson.databind.json.JsonMapper;

import static cn.campus.office.ai.CampusAiGateway.Status.*;
import static cn.campus.office.ai.CampusAiProvider.*;
import static org.junit.jupiter.api.Assertions.*;

class CampusAiSlotsTest {
    private static final Request INPUT = new Request(Task.CONTRACT, Map.of(Field.PAYMENT_TERMS, Fact.HIGH_RISK));
    private static final JsonMapper JSON = new JsonMapper();

    private static MockEnvironment settings() {
        var env = new MockEnvironment();
        OfflineAdvicePilot.fixtureSettings(null).forEach(env::setProperty);
        return env;
    }

    @Test void sameModelNameInSeparateSlotsKeepsItsOwnTransportAndInvalidResponseUsage() {
        String alias = "advice-fixture-123";
        var env = new MockEnvironment();
        OfflineAdvicePilot.fixtureSettings(alias).forEach(env::setProperty);
        var gateway = gateway(env, OfflineAdvicePilot::answer, System::nanoTime);
        assertEquals(List.of("fixture-a", "fixture-a-alt", alias), gateway.models("a"));
        var travel = new Request(Task.CLAIM_GUIDE, Map.of(Field.CATEGORY, Fact.REQUIRED),
                Map.of(Field.CATEGORY, List.of("travel")));
        assertEquals(new CampusAiGateway.Result(INVALID, Map.of(), 0, 0), gateway.suggest("default", alias, travel));
        assertEquals(new CampusAiGateway.Result(INVALID, Map.of(), 137, 11), gateway.suggest("a", alias, travel));
        assertEquals(OK, gateway.probe("a", alias).status());
        assertEquals(OK, gateway.suggest("a", alias, INPUT).status());
    }

    private static CampusAiGateway gateway(MockEnvironment env, OpenAiCampusProvider.Transport transport, LongSupplier clock) {
        var factory = new DefaultListableBeanFactory();
        factory.registerSingleton("offline", new OpenAiCampusProvider(env, transport, clock));
        return new CampusAiGateway(env, factory.getBeanProvider(CampusAiProvider.class));
    }

    @Test void exposesOnlyPublicMetadataAndNeverFallsThroughToAnotherSlot() {
        var env = settings().withProperty("CAMPUS_AI_A_MODELS", " fixture-a-alt, fixture-a, fixture-a-alt ");
        var calls = new AtomicInteger();
        var gateway = gateway(env, r -> { calls.incrementAndGet(); return OfflineAdvicePilot.answer(r); }, System::nanoTime);
        assertEquals(List.of(new CampusAiGateway.Slot("default", "models.invalid", "fixture", true),
                new CampusAiGateway.Slot("a", "a.models.invalid", "fixture-a", true),
                new CampusAiGateway.Slot("b", "b.models.invalid", "fixture-b", true),
                new CampusAiGateway.Slot("c", "", "", false)), gateway.slots());
        assertEquals(List.of("fixture-a", "fixture-a-alt"), gateway.models("a"));
        assertEquals(List.of("fixture"), gateway.models("default"));
        assertThrows(UnsupportedOperationException.class, () -> gateway.models("a").clear());
        assertTrue(gateway.available("a", null));
        assertFalse(gateway.available("a", "fixture"));
        assertFalse(gateway.available("c", ""));
        assertTrue(gateway.models(null).isEmpty());
        assertTrue(gateway.models("CAMPUS_AI_A_API_KEY").isEmpty());
        assertEquals(INVALID, gateway.probe(null, "").status());
        assertEquals(INVALID, gateway.probe("https://models.invalid", "fixture").status());
        assertEquals(INVALID, gateway.suggest("default", "fixture-a", INPUT).status());
        assertEquals(INVALID, gateway.probe("a", "fixture-a ").status());
        assertEquals(UNAVAILABLE, gateway.probe("c", "").status());
        assertEquals(0, calls.get());
        assertEquals(OK, gateway.suggest(INPUT).status());
        assertEquals(OK, gateway.suggest("a", "fixture-a-alt", INPUT).status());
        assertEquals(2, calls.get());
    }

    @Test void malformedModelListDisablesOnlyThatSlotAndGlobalOffHidesAllMetadata() {
        for (String bad : List.of("x,,y", "x,https://example.invalid", "x,fixture-a-key", "a".repeat(129),
                String.join(",", java.util.stream.IntStream.range(0, 32).mapToObj(i -> "extra" + i).toList()))) {
            var gateway = gateway(settings().withProperty("CAMPUS_AI_A_MODELS", bad),
                    OfflineAdvicePilot::answer, System::nanoTime);
            assertTrue(gateway.models("a").isEmpty());
            assertFalse(gateway.available("a", "fixture-a"));
            assertEquals(UNAVAILABLE, gateway.probe("a", "").status());
            assertEquals(OK, gateway.probe("default", "").status());
        }
        var demo = settings();
        demo.setActiveProfiles("demo");
        for (var env : List.of(demo, settings().withProperty("CAMPUS_AI_ENABLED", "0"))) {
            var gateway = gateway(env, r -> fail(), System::nanoTime);
            assertEquals(4, gateway.slots().size());
            assertTrue(gateway.slots().stream().allMatch(s -> !s.configured() && s.host().isEmpty() && s.model().isEmpty()));
            assertFalse(gateway.available("a", ""));
            assertEquals(DISABLED, gateway.probe("a", "").status());
        }
    }

    @Test void probesUseOnlyFixedGuideAndSelectedCredentialsWithBoundedTimeout() {
        for (long seconds : List.of(2L, 60L)) {
            var sent = new AtomicReference<HttpRequest>();
            var env = settings().withProperty("CAMPUS_AI_TIMEOUT_SECONDS", Long.toString(seconds));
            var gateway = gateway(env, r -> {
                assertTrue(Thread.currentThread().isVirtual());
                sent.set(r);
                return OfflineAdvicePilot.answer(r);
            }, System::nanoTime);
            TransactionSynchronizationManager.setActualTransactionActive(true);
            try { assertEquals(WRONG_CONTEXT, gateway.probe("a", "").status()); }
            finally { TransactionSynchronizationManager.setActualTransactionActive(false); }
            assertNull(sent.get());
            assertEquals(new CampusAiGateway.Result(OK, Map.of(Field.CATEGORY, Advice.CONFIRM_POLICY), 137, 11),
                    gateway.probe("a", "fixture-a-alt"));
            var request = sent.get();
            assertEquals(Duration.ofSeconds(Math.min(8, seconds)), request.timeout().orElseThrow());
            assertEquals(List.of("Bearer fixture-a-key"), request.headers().allValues("Authorization"));
            var body = JSON.readTree(OfflineAdvicePilot.body(request));
            assertEquals("fixture-a-alt", body.path("model").asString());
            var facts = JSON.readTree(body.path("messages").get(1).path("content").asString());
            assertEquals("CLAIM_GUIDE", facts.path("task").asString());
            assertEquals("{\"CATEGORY\":\"REQUIRED\"}", facts.path("facts").toString());
            assertEquals("{\"CATEGORY\":[\"procurement\"]}", facts.path("signals").toString());
            assertEquals(OK, gateway.suggest("a", "", INPUT).status());
            assertEquals(Duration.ofSeconds(seconds), sent.get().timeout().orElseThrow());
        }
    }

    @Test void sharedConcurrencyCoversProbesAndBusinessCallsAcrossSlots() throws Exception {
        var entered = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var gateway = gateway(settings().withProperty("CAMPUS_AI_MAX_CONCURRENCY", "1"), r -> {
            entered.countDown();
            assertTrue(release.await(5, TimeUnit.SECONDS));
            return OfflineAdvicePilot.answer(r);
        }, System::nanoTime);
        var probe = CompletableFuture.supplyAsync(() -> gateway.probe("a", "fixture-a"));
        try {
            assertTrue(entered.await(3, TimeUnit.SECONDS));
            assertEquals(BUSY, gateway.suggest(INPUT).status());
            assertEquals(BUSY, gateway.probe("b", "").status());
        } finally { release.countDown(); }
        assertEquals(OK, probe.get(3, TimeUnit.SECONDS).status());
        assertEquals(OK, gateway.suggest(INPUT).status());
    }

    @Test void completedCallsReturnTheirOnlyPermitBeforeTheNextDispatch() {
        var calls = new AtomicInteger();
        var gateway = gateway(settings().withProperty("CAMPUS_AI_MAX_CONCURRENCY", "1"), r -> {
            calls.incrementAndGet();
            return OfflineAdvicePilot.answer(r);
        }, System::nanoTime);
        // Neither an invalid model nor a missing provider may consume the next caller's slot.
        for (int i = 0; i < 200; i++) {
            assertEquals(INVALID, gateway.suggest("default", "fixture-a", INPUT).status());
            assertEquals(UNAVAILABLE, gateway.probe("c", "").status());
        }
        assertEquals(0, calls.get());
        assertEquals(OK, gateway.suggest(INPUT).status());
        assertEquals(1, calls.get());
    }

    @Test void rateCapBelongsToSlotNotModelOrOperation() {
        var clock = new AtomicLong();
        var gateway = gateway(settings().withProperty("CAMPUS_AI_REQUESTS_PER_MINUTE", "1"),
                OfflineAdvicePilot::answer, clock::get);
        assertEquals(OK, gateway.probe("a", "").status());
        assertFalse(gateway.available("a", "fixture-a-alt"));
        assertEquals(BUSY, gateway.suggest("a", "fixture-a-alt", INPUT).status());
        assertEquals(OK, gateway.suggest(INPUT).status());
        clock.addAndGet(Duration.ofMinutes(1).toNanos());
        assertEquals(OK, gateway.suggest("a", "fixture-a-alt", INPUT).status());
        assertEquals(BUSY, gateway.probe("a", "").status());
    }

    @Test void repeatedServiceErrorsTripOnlyTheFailingCircuit() {
        var clock = new AtomicLong();
        var attempts = new AtomicInteger();
        var gateway = gateway(settings(), r -> { attempts.incrementAndGet(); return OfflineAdvicePilot.answer(r); }, clock::get);
        assertEquals(UNAVAILABLE, gateway.suggest("b", "fixture-b", INPUT).status());
        assertEquals(UNAVAILABLE, gateway.probe("b", "").status());
        assertEquals(UNAVAILABLE, gateway.probe("b", "").status());
        assertFalse(gateway.available("b", null));
        assertEquals(BUSY, gateway.probe("b", "").status());
        assertEquals(3, attempts.get());
        assertTrue(gateway.slots().get(2).configured());
        assertEquals(OK, gateway.suggest("a", "fixture-a-alt", INPUT).status());
        clock.addAndGet(Duration.ofMinutes(1).toNanos());
        assertTrue(gateway.available("b", ""));
        assertEquals(UNAVAILABLE, gateway.probe("b", "").status());
        assertFalse(gateway.available("b", ""));
    }
}
