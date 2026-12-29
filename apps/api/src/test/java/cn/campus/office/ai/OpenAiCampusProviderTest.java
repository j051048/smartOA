package cn.campus.office.ai;

import java.io.IOException;
import java.net.http.HttpRequest;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.support.DefaultListableBeanFactory;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.mock.env.MockEnvironment;
import tools.jackson.databind.json.JsonMapper;

import static cn.campus.office.ai.CampusAiGateway.Status.*;
import static cn.campus.office.ai.CampusAiProvider.*;
import static org.junit.jupiter.api.Assertions.*;

class OpenAiCampusProviderTest {
    private static final String DUMMY = "TEST_ONLY_NOT_A_REAL_CREDENTIAL";
    private static final String OUTPUT = "{\"advice\":{\"AMOUNT\":\"VERIFY_AMOUNT\"}}";
    private static final JsonMapper JSON = new JsonMapper();
    private static final Request BILL = new Request(Task.INVOICE, Map.of(Field.AMOUNT, Fact.CONFLICT),
            Map.of(Field.AMOUNT, List.of("invoice_amount_mismatch")));

    private static MockEnvironment configured() {
        return new MockEnvironment().withProperty("CAMPUS_AI_ENABLED", "1")
                .withProperty("CAMPUS_AI_BASE_URL", "https://models.invalid/v1/")
                .withProperty("CAMPUS_AI_API_KEY", DUMMY)
                .withProperty("CAMPUS_AI_CHAT_MODEL", "office-test");
    }

    private static CampusAiGateway gateway(OpenAiCampusProvider.Transport transport) {
        var factory = new DefaultListableBeanFactory();
        var env = configured();
        factory.registerSingleton("compatible", new OpenAiCampusProvider(env, transport, System::nanoTime));
        return new CampusAiGateway(env, factory.getBeanProvider(CampusAiProvider.class));
    }

    private static String envelope(String content) {
        return """
                {"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":%s}}],
                 "usage":{"prompt_tokens":137,"completion_tokens":11,"total_tokens":148}}
                """.formatted(JSON.writeValueAsString(content));
    }

    private static OpenAiCampusProvider.Reply reply(int code, String text) {
        return new OpenAiCampusProvider.Reply(code, "identity", "application/json; charset=utf-8",
                text.getBytes(StandardCharsets.UTF_8));
    }

    @Test void outboundProjectionAndMeasuredResponse() {
        var sent = new AtomicReference<HttpRequest>();
        var gateway = gateway(request -> { sent.set(request); return reply(200, envelope(OUTPUT)); });
        assertTrue(gateway.enabled());
        assertTrue(gateway.available());
        assertEquals(2, gateway.maxConcurrency());
        var result = gateway.suggest(BILL);
        assertEquals(new CampusAiGateway.Result(OK, Map.of(Field.AMOUNT, Advice.VERIFY_AMOUNT), 137, 11), result);
        var request = sent.get();
        assertEquals("POST", request.method());
        assertEquals("https://models.invalid/v1/chat/completions", request.uri().toString());
        assertEquals(Duration.ofSeconds(60), request.timeout().orElseThrow());
        assertEquals(List.of("Bearer " + DUMMY), request.headers().allValues("Authorization"));
        var raw = OfflineAdvicePilot.body(request);
        assertFalse(raw.contains(DUMMY));
        var data = JSON.readTree(raw);
        assertEquals("office-test", data.get("model").asString());
        assertFalse(data.get("stream").asBoolean());
        assertFalse(data.get("store").asBoolean());
        assertEquals(512, data.get("max_tokens").asInt());
        assertEquals("json_object", data.get("response_format").get("type").asString());
        var evidence = JSON.readTree(data.get("messages").get(1).get("content").asString());
        assertEquals(4, evidence.size());
        assertEquals("INVOICE", evidence.get("task").asString());
        assertEquals("CONFLICT", evidence.get("facts").get("AMOUNT").asString());
        assertEquals("invoice_amount_mismatch", evidence.get("signals").get("AMOUNT").get(0).asString());
        assertFalse(evidence.get("candidates").toString().contains("CHECK_DUPLICATE"));
    }

    @Test void noNetworkWithInvalidConfigOrDemoProfile() {
        for (String endpoint : List.of("", "http://models.invalid/v1", "https://user@models.invalid",
                "https://models.invalid?a", "https://models.invalid#frag", "https://models.invalid:65539",
                "https://models.invalid/../../", "https://models.invalid/v1/chat/completions")) {
            var env = configured().withProperty("CAMPUS_AI_BASE_URL", endpoint);
            assertFalse(new OpenAiCampusProvider(env, r -> fail(), System::nanoTime).available());
        }
        for (var key : List.of("CAMPUS_AI_ENABLED", "CAMPUS_AI_API_KEY", "CAMPUS_AI_CHAT_MODEL",
                "CAMPUS_AI_REQUESTS_PER_MINUTE")) {
            var env = configured().withProperty(key, "");
            assertFalse(new OpenAiCampusProvider(env, r -> fail(), System::nanoTime).available());
        }
        var env = configured();
        env.setActiveProfiles("local", "demo");
        assertFalse(new OpenAiCampusProvider(env, r -> fail(), System::nanoTime).available());
    }

    @Test void onlyLocalCandidatesMayBeChosen() {
        var manual = new Request(Task.CONTRACT, Map.of(Field.PAYMENT_TERMS, Fact.HIGH_RISK),
                Map.of(Field.PAYMENT_TERMS, List.of("advance_payment", "negated")));
        assertFalse(manual.allows(Field.PAYMENT_TERMS, Advice.CLARIFY_PAYMENT));
        assertTrue(manual.allows(Field.PAYMENT_TERMS, Advice.COMPARE_ORIGINAL));
        for (String raw : List.of("提交审批", "x\nnote", "bad-field", "https://a.invalid", "a".repeat(49)))
            assertThrows(IllegalArgumentException.class, () -> new Request(Task.CONTRACT, manual.facts(),
                    Map.of(Field.PAYMENT_TERMS, List.of(raw))));
        assertThrows(IllegalArgumentException.class, () -> new Request(Task.CONTRACT, manual.facts(),
                Map.of(Field.PARTY, List.of("school_a"))));
        assertThrows(IllegalArgumentException.class, () -> new Request(Task.CONTRACT, manual.facts(),
                Map.of(Field.PAYMENT_TERMS, java.util.Collections.nCopies(9, "conditional"))));
        var missing = new Request(Task.SUPPLEMENT, Map.of(Field.INVOICE, Fact.MISSING));
        assertTrue(missing.allows(Field.INVOICE, Advice.ADD_INVOICE));
        assertFalse(missing.allows(Field.INVOICE, Advice.ADD_CONTRACT));
        assertFalse(missing.allows(Field.INVOICE, Advice.REPLACE_SCAN));
        var duplicate = new Request(Task.INVOICE, Map.of(Field.INVOICE, Fact.WARNING),
                Map.of(Field.INVOICE, List.of("duplicate_invoice")));
        assertFalse(duplicate.allows(Field.INVOICE, Advice.ADD_INVOICE));
        assertTrue(duplicate.allows(Field.INVOICE, Advice.CHECK_DUPLICATE));
        var failed = new Request(Task.RECEIPT, Map.of(Field.QUALITY, Fact.WARNING),
                Map.of(Field.QUALITY, List.of("recognition_failed")));
        assertTrue(failed.allows(Field.QUALITY, Advice.REPLACE_SCAN));
    }

    @Test @ExtendWith(OutputCaptureExtension.class)
    void invalidOrTruncatedOutputIsNeverForwarded(CapturedOutput log) {
        String ok = envelope(OUTPUT);
        for (String malformed : List.of("", "null", "{}", ok + "{}", ok.replace("stop", "length"),
                ok.replace("\"role\"", "\"tool_calls\":[{}],\"role\""),
                ok.replace("\"role\"", "\"refusal\":\"" + DUMMY + "\",\"role\""),
                ok.replace("\"role\"", "\"role\":\"user\",\"role\""),
                ok.replace("137", "-1"), ok.replace("137", "137.0"), ok.replace("148", "149"),
                ok.replace("137", "99999999999999999999999"), ok.replace("usage", "unknown"),
                envelope(OUTPUT + " {}"), envelope(OUTPUT.replace("\"AMOUNT\"", "\"AMOUNT\":\"CONFIRM\",\"AMOUNT\"")),
                envelope(OUTPUT.replace("AMOUNT", "BUDGET")), envelope(OUTPUT.replace("VERIFY_AMOUNT", "CHECK_DUPLICATE")),
                envelope(OUTPUT.replace("VERIFY_AMOUNT", "APPROVE")),
                envelope(OUTPUT.replace("\"advice\"", "\"other\":\"" + DUMMY + "\",\"advice\"")),
                ok + " ".repeat(65537))) {
            var result = gateway(r -> reply(200, malformed)).suggest(BILL);
            assertEquals(INVALID, result.status());
            assertTrue(result.advice().isEmpty());
            assertFalse(result.toString().contains(DUMMY));
        }
        assertEquals(INVALID, gateway(r -> new OpenAiCampusProvider.Reply(200, "gzip", "application/json",
                ok.getBytes(StandardCharsets.UTF_8))).suggest(BILL).status());
        assertFalse(log.getAll().contains(DUMMY));
    }

    @Test void verifiedUsageSurvivesBadAdviceButStillTripsTheCircuit() {
        String ok = envelope(OUTPUT);
        var paid = new CampusAiGateway.Result(INVALID, Map.of(), 137, 11);
        for (String response : List.of(ok.replace("stop", "length"), ok.replace("stop", "content_filter"),
                ok.replace("\"role\"", "\"tool_calls\":[{}],\"role\""),
                envelope("{"), envelope(OUTPUT.replace("VERIFY_AMOUNT", "CHECK_DUPLICATE")),
                envelope(OUTPUT.replace("AMOUNT", "BUDGET")), envelope(OUTPUT.replace("VERIFY_AMOUNT", "APPROVE")))) {
            var result = gateway(r -> reply(200, response)).suggest(BILL);
            assertEquals(paid, result);
            assertEquals("rule", result.source());
        }
        var gateway = gateway(r -> reply(200, envelope("{}")));
        for (int i = 0; i < 3; i++) assertEquals(paid, gateway.suggest(BILL));
        assertFalse(gateway.available());
        assertEquals(new CampusAiGateway.Result(BUSY, Map.of(), 0, 0), gateway.suggest(BILL));
    }

    @Test void invalidEnvelopesAndUnverifiedUsageAreNeverBilled() {
        String bad = envelope("{");
        var free = new CampusAiGateway.Result(INVALID, Map.of(), 0, 0);
        for (String response : List.of(bad + "{}", bad.replace("assistant", "user"), bad.replace("stop", "unknown"),
                bad.replace("\"choices\"", "\"error\":{},\"choices\""),
                bad.replace("137", "0"), bad.replace("137", "137.0"), bad.replace("137", "\"137\""),
                bad.replace("137", "16385").replace("148", "16396"),
                bad.replace(":11", ":513").replace("148", "650"), bad.replace("148", "149"),
                bad.replace("137", "137,\"prompt_tokens\":137"), bad.replace("usage", "other"))) {
            assertEquals(free, gateway(r -> reply(200, response)).suggest(BILL));
        }
        assertEquals(free, gateway(r -> reply(403, bad)).suggest(BILL));
        assertEquals(new CampusAiGateway.Result(UNAVAILABLE, Map.of(), 0, 0),
                gateway(r -> reply(503, bad)).suggest(BILL));
    }

    @Test void transportFailuresAreNotRetriedAndThrottleImmediately() {
        var attempts = new AtomicInteger();
        var gateway = gateway(r -> { attempts.incrementAndGet(); return reply(429, DUMMY); });
        assertEquals(BUSY, gateway.suggest(BILL).status());
        assertFalse(gateway.available());
        assertEquals(BUSY, gateway.suggest(BILL).status());
        assertEquals(1, attempts.get());
        for (int status : List.of(301, 302, 307, 401, 403))
            assertEquals(INVALID, gateway(r -> reply(status, DUMMY)).suggest(BILL).status());
        for (int status : List.of(500, 503))
            assertEquals(UNAVAILABLE, gateway(r -> reply(status, DUMMY)).suggest(BILL).status());
        assertEquals(UNAVAILABLE, gateway(r -> { throw new IOException(DUMMY); }).suggest(BILL).status());
        assertEquals(TIMEOUT, gateway(r -> { throw new HttpTimeoutException(DUMMY); }).suggest(BILL).status());
    }

    @Test void rollingQuotaAndSingleRecoveryProbe() {
        var time = new AtomicLong();
        var rpm = new ModelCallLimit(1, time::get);
        rpm.finish(rpm.acquire(), true, false);
        assertThrows(RejectedExecutionException.class, rpm::acquire);
        time.addAndGet(Duration.ofMinutes(1).toNanos());
        assertTrue(rpm.available());
        var breaker = new ModelCallLimit(10, time::get);
        long earlier = breaker.acquire();
        for (int i = 0; i < 3; i++) breaker.finish(breaker.acquire(), false, false);
        breaker.finish(earlier, true, false);
        assertFalse(breaker.available());
        time.addAndGet(Duration.ofMinutes(1).toNanos());
        long probe = breaker.acquire();
        assertThrows(RejectedExecutionException.class, breaker::acquire);
        breaker.finish(probe, false, false);
        assertFalse(breaker.available());
        time.addAndGet(Duration.ofMinutes(1).toNanos());
        breaker.finish(breaker.acquire(), true, false);
        assertTrue(breaker.available());
    }

    @Test void unknownEvidenceNeverReachesTransportEvenIfItLooksLikeASafeCode() {
        var calls = new AtomicInteger();
        var gateway = gateway(r -> { calls.incrementAndGet(); return reply(200, envelope(OUTPUT)); });
        for (String unknown : List.of("arbitrary_untrusted_code", "invoice_12345678901234567890")) {
            var bad = new Request(Task.INVOICE, BILL.facts(), Map.of(Field.AMOUNT, List.of(unknown)));
            assertEquals(INVALID, gateway.suggest(bad).status());
        }
        assertEquals(0, calls.get());
        assertEquals(OK, gateway.suggest(BILL).status());
        assertEquals(1, calls.get());
    }

    @Test void integrationPilotProjectsOnlyKnownCodesAndModelsAllScenes() {
        var gateway = gateway(OfflineAdvicePilot::answer);
        for (var task : Task.values()) {
            var input = new Request(task, Map.of(Field.PAYMENT_TERMS, Fact.HIGH_RISK),
                    Map.of(Field.PAYMENT_TERMS, List.of("advance_payment", "school_a")));
            var result = gateway.suggest(input);
            assertEquals(new CampusAiGateway.Result(OK, Map.of(Field.PAYMENT_TERMS, Advice.CLARIFY_PAYMENT), 137, 11), result);
        }
        assertThrows(IllegalStateException.class, () -> new OfflineAdvicePilot().offlineProvider(configured()));
        for (String category : List.of("travel", "rental", "service")) {
            var input = new Request(Task.CLAIM_GUIDE, Map.of(Field.CATEGORY, Fact.REQUIRED),
                    Map.of(Field.CATEGORY, List.of(category)));
            assertEquals(switch (category) {
                case "travel" -> INVALID;
                case "rental" -> UNAVAILABLE;
                default -> BUSY;
            }, gateway(OfflineAdvicePilot::answer).suggest(input).status());
        }
    }

    @Test void primaryProviderCanRunOfflineWhileProductionProviderHasNoKey() {
        try (var context = new AnnotationConfigApplicationContext()) {
            context.setEnvironment(new MockEnvironment().withProperty("CAMPUS_AI_ENABLED", "1"));
            context.register(CampusAiGateway.class, OpenAiCampusProvider.class);
            context.registerBean("fake", CampusAiProvider.class,
                    () -> (r,t) -> new Proposal(Map.of(Field.AMOUNT, Advice.VERIFY_AMOUNT), 3, 4),
                    definition -> definition.setPrimary(true));
            context.refresh();
            assertEquals(2, context.getBeansOfType(CampusAiProvider.class).size());
            var gateway = context.getBean(CampusAiGateway.class);
            assertTrue(gateway.available());
            assertEquals(OK, gateway.suggest(BILL).status());
        }
    }
}
