package cn.campus.office.ai;

import java.io.ByteArrayOutputStream;
import java.net.http.HttpRequest;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.Flow;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Primary;
import org.springframework.core.env.Environment;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.StandardEnvironment;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

import static cn.campus.office.ai.CampusAiProvider.*;

/** Test classpath only. Process the production wire representation entirely in memory. */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "campus.qa-advice", havingValue = "true")
class OfflineAdvicePilot {
    private static final String JDBC = "jdbc:mysql://127.0.0.1:13346/campus_office?"
            + "connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&sslMode=REQUIRED";
    private static final JsonMapper JSON = JsonMapper.builder()
            .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, DeserializationFeature.FAIL_ON_TRAILING_TOKENS).build();

    @Bean @Primary
    OpenAiCampusProvider offlineProvider(Environment env) {
        require(Boolean.getBoolean("campus.isolated-previews") && JDBC.equals(env.getProperty("spring.datasource.url"))
                && "local".equals(env.getProperty("spring.profiles.active"))
                && Set.of(env.getActiveProfiles()).equals(Set.of("local"))
                && "127.0.0.1".equals(env.getProperty("server.address"))
                && "1".equals(env.getProperty("CAMPUS_AI_ENABLED"))
                && !env.containsProperty("CAMPUS_AI_API_KEY") && !env.containsProperty("CAMPUS_AI_BASE_URL"));
        var isolated = new StandardEnvironment();
        isolated.setActiveProfiles("local");
        isolated.getPropertySources().addFirst(new MapPropertySource("synthetic", Map.of(
                "CAMPUS_AI_ENABLED", "1", "CAMPUS_AI_API_KEY", "fixture-only",
                "CAMPUS_AI_BASE_URL", "https://models.invalid/v1", "CAMPUS_AI_CHAT_MODEL", "fixture",
                "CAMPUS_AI_REQUESTS_PER_MINUTE", env.getProperty("CAMPUS_AI_REQUESTS_PER_MINUTE", "30"))));
        return new OpenAiCampusProvider(isolated, OfflineAdvicePilot::answer, System::nanoTime);
    }

    private static void require(boolean ok) {
        if (!ok) throw new IllegalStateException("Invalid isolated advice fixture or request");
    }

    static String body(HttpRequest request) {
        var out = new ByteArrayOutputStream();
        request.bodyPublisher().orElseThrow().subscribe(new Flow.Subscriber<>() {
            public void onSubscribe(Flow.Subscription s) { s.request(Long.MAX_VALUE); }
            public void onNext(ByteBuffer data) {
                byte[] bytes = new byte[data.remaining()];
                data.get(bytes);
                out.writeBytes(bytes);
            }
            public void onError(Throwable failure) { require(false); }
            public void onComplete() {}
        });
        return out.toString(StandardCharsets.UTF_8);
    }

    private record Evidence(Task task, Map<Field, Fact> facts, Map<Field, List<String>> signals,
                            Map<Field, List<Advice>> candidates) {}

    static OpenAiCampusProvider.Reply answer(HttpRequest request) throws InterruptedException {
        require(request.uri().toString().equals("https://models.invalid/v1/chat/completions"));
        var root = JSON.readTree(body(request));
        var messages = root.get("messages");
        require(root.size() == 6 && messages.size() == 2 && messages.get(1).size() == 2
                && messages.get(1).get("role").asString().equals("user"));
        var evidence = JSON.readValue(messages.get(1).get("content").asString(), Evidence.class);
        var input = new Request(evidence.task, evidence.facts, evidence.signals);
        require(OpenAiCampusProvider.acceptsSignals(input));
        require(evidence.candidates.keySet().equals(input.facts().keySet()));
        var decisions = new EnumMap<Field, Advice>(Field.class);
        for (var entry : evidence.candidates.entrySet()) {
            var field = entry.getKey();
            require(entry.getValue().equals(Arrays.stream(Advice.values()).filter(a -> input.allows(field, a)).toList()));
            Advice action = switch (field) {
                case CATEGORY -> Advice.CONFIRM_POLICY;
                case AMOUNT -> Advice.VERIFY_AMOUNT;
                case PARTY -> Advice.VERIFY_PARTIES;
                case DATE -> Advice.VERIFY_DATE;
                case PROJECT, BUDGET -> Advice.CHECK_BUDGET;
                case SIGNATURE -> Advice.VERIFY_SIGNATURE;
                case PAYMENT_TERMS -> Advice.CLARIFY_PAYMENT;
                case ACCEPTANCE -> Advice.CLARIFY_ACCEPTANCE;
                case LIABILITY -> Advice.CLARIFY_LIABILITY;
                case DEADLINE -> Advice.CLARIFY_DEADLINE;
                case INVOICE -> Advice.ADD_INVOICE;
                case RECEIPT -> Advice.ADD_RECEIPT;
                case CONTRACT -> Advice.ADD_CONTRACT;
                case APPROVAL -> Advice.ADD_APPROVAL;
                case QUALITY -> Advice.REPLACE_SCAN;
                case MATERIAL -> Advice.REQUEST_REVIEW;
            };
            if (input.allows(field, Advice.CHECK_DUPLICATE)) action = Advice.CHECK_DUPLICATE;
            decisions.put(field, input.allows(field, action) ? action : Advice.COMPARE_ORIGINAL);
        }
        if (input.task() == Task.CLAIM_GUIDE) {
            var codes = input.signals().getOrDefault(Field.CATEGORY, List.of());
            if (codes.contains("travel")) return reply(200, "{");
            if (codes.contains("rental")) return reply(503, "{}");
            if (codes.contains("repair")) Thread.sleep(Duration.ofSeconds(4));
            if (codes.contains("service")) return reply(429, "{}");
        }
        var content = JSON.writeValueAsString(Map.of("advice", decisions));
        return reply(200, JSON.writeValueAsString(Map.of("choices", List.of(Map.of("finish_reason", "stop",
                "message", Map.of("role", "assistant", "content", content))),
                "usage", Map.of("prompt_tokens", 137, "completion_tokens", 11, "total_tokens", 148))));
    }

    private static OpenAiCampusProvider.Reply reply(int status, String body) {
        return new OpenAiCampusProvider.Reply(status, "identity", "application/json", body.getBytes(StandardCharsets.UTF_8));
    }
}
