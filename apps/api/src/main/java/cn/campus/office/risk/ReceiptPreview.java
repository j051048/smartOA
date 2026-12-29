package cn.campus.office.risk;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.RiskPolicies.Basis;

/** Test the local service contract without sending personal or document data. */
@Service
public class ReceiptPreview {
    private final URI endpoint;
    private final HttpClient client = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)
        .connectTimeout(Duration.ofSeconds(1)).followRedirects(HttpClient.Redirect.NEVER).build();
    private final ObjectMapper mapper;

    public ReceiptPreview(ObjectMapper mapper, @Value("${campus.risk.port}") int port,
                          @Value("${CAMPUS_RISK_HOST:127.0.0.1}") String host) {
        this.endpoint = endpoint(host, port);
        this.mapper = mapper;
    }

    static URI endpoint(String host, int port) {
        if (port < 1 || port > 65535) throw new IllegalArgumentException("风控服务端口无效");
        // Loopback or a single trusted Docker network alias. Never accept a URL or arbitrary IP.
        if (!"127.0.0.1".equals(host) && !host.matches("[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?"))
            throw new IllegalArgumentException("风控服务地址须为回环地址或容器服务名");
        return URI.create("http://" + host + ":" + port + "/v1/receipt-preview");
    }

    public boolean healthy() {
        var request = HttpRequest.newBuilder(endpoint.resolve("/health")).timeout(Duration.ofSeconds(2)).GET().build();
        try {
            var response = client.send(request, HttpResponse.BodyHandlers.ofByteArray());
            return response.statusCode() == 200 && validHealth(mapper, response.body());
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
        } catch (IOException unavailable) {
            // Never expose a runtime address or an invalid response in diagnostics.
        }
        return false;
    }

    static boolean validHealth(ObjectMapper mapper, byte[] body) {
        try {
            var data = mapper.readTree(body);
            return data != null && "ok".equals(data.path("status").asString(""))
                && "manual_review".equals(data.path("mode").asString(""));
        } catch (tools.jackson.core.JacksonException invalid) {
            return false;
        }
    }

    public record Result(String status, boolean requiresManualReview, Long thresholdCents, String message) {}

    public Result check(long cents,long publishedLimit,Basis basis) {
        String body = """
            {"%s_cents":%d,"threshold_cents":%d}
            """.formatted(basis.name(),cents,publishedLimit);
        var request = HttpRequest.newBuilder(endpoint).timeout(Duration.ofSeconds(3))
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(body)).build();
        try {
            var response = client.send(request, HttpResponse.BodyHandlers.ofByteArray());
            if (response.statusCode() == 200) {
                var data = mapper.readTree(response.body());
                var limit = data.path("threshold_cents");
                boolean warning = cents >= limit.asLong(0L);
                String expected = warning ? "warning" : "manual_review";
                if (limit.isIntegralNumber() && limit.asLong() == publishedLimit
                    && "receipt".equals(data.path("kind").asString(""))
                    && expected.equals(data.path("status").asString(""))
                    && data.path("requires_manual_review").isBoolean()
                    && data.path("requires_manual_review").asBoolean()) {
                    return new Result(expected, true, limit.asLong(),
                        basis.label+(warning ? "达到预警阈值，请人工复核。" : "低于预警阈值，仍需人工确认。"));
                }
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } catch (IOException | tools.jackson.core.JacksonException unavailable) {
            // Intentionally omit the request and response contents from logs.
        }
        return new Result("unavailable", true, null, "风控服务不可用或响应无效，转人工核对。");
    }
}
