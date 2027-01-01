package cn.campus.office.api;

import cn.campus.office.platform.MaterialCatalog;
import cn.campus.office.platform.SubmissionHints;
import com.fasterxml.jackson.annotation.JsonUnwrapped;
import com.fasterxml.jackson.annotation.JsonInclude;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import cn.campus.office.platform.RiskPolicies;
import cn.campus.office.risk.ReceiptPreview;
import java.util.Map;
import java.util.Set;
import org.springframework.boot.availability.ApplicationAvailability;
import org.springframework.boot.availability.ReadinessState;
import org.springframework.http.ResponseEntity;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.*;

@Profile("local")
@RestController
@RequestMapping("/api/v1")
class LocalApi {
    private final String mode;
    private final boolean demo;
    private final ReceiptPreview preview;
    private final RiskPolicies risk;
    private final MaterialCatalog materials;
    private final SubmissionHints hints;
    record Precheck(@JsonUnwrapped MaterialCatalog.Preview policy,
                    @JsonInclude(JsonInclude.Include.NON_NULL) SubmissionHints.Simulation simulation) {}
    private final ApplicationAvailability availability;
    private final BuildInfo build;

    LocalApi(SubmissionHints hints, ReceiptPreview preview, MaterialCatalog materials, ApplicationAvailability availability,RiskPolicies risk,
             org.springframework.core.env.Environment env) {
        this.demo = env.matchesProfiles("demo");
        this.mode = env.matchesProfiles("school") ? "school" : "local";
        this.hints = hints;
        this.risk = risk;
        this.preview = preview;
        this.materials = materials;
        this.availability = availability;
        this.build = BuildInfo.load(env);
    }

    @GetMapping("/status")
    ResponseEntity<?> status() {
        if (availability.getReadinessState() != ReadinessState.ACCEPTING_TRAFFIC)
            return ResponseEntity.status(503).body(Map.of("message","正在准备校园服务"));
        var status=new java.util.LinkedHashMap<String,Object>();
        status.put("status","ok");
        status.put("service","campus-office");
        status.put("mode",mode);
        if(demo) status.put("environment","demo"); // Older clients still accept mode=local.
        status.put("rulesReady",materials.ready());
        // Optional additive fields: older APIs or deployments without a build revision stay valid.
        status.put("version",build.version());
        if(build.revision()!=null) status.put("revision",build.revision());
        return ResponseEntity.ok(status);
    }

    @PostMapping(path="/reimbursements/precheck", consumes=MediaType.APPLICATION_JSON_VALUE)
    Precheck precheck(@AuthenticationPrincipal Object identity,@RequestBody Map<String, Object> input) {
        if (!input.keySet().equals(Set.of("category", "amountCents"))
            || !(input.get("category") instanceof String category)) {
            throw new IllegalArgumentException();
        }
        long amount=cents(input.get("amountCents"));
        var policy=materials.preview(category,amount);
        return new Precheck(policy,hints.read(identity,category,amount));
    }

    /** Only one synthetic amount, no original files, user identity or decision data. */
    @PostMapping(path="/risk/receipt-preview", consumes=MediaType.APPLICATION_JSON_VALUE)
    ReceiptPreview.Result receipt(@RequestBody Map<String, Object> input) {
        var active=risk.current();
        String field=active.thresholdBasis()==RiskPolicies.Basis.line_amount ? "lineAmountCents" : "unitPriceCents";
        if (!input.keySet().equals(Set.of(field))) {
            throw new IllegalArgumentException();
        }
        return preview.check(cents(input.get(field)),active.thresholdCents(),active.thresholdBasis());
    }

    // Reject rather than coerce floats, booleans, numeric strings or overflows.
    private long cents(Object value) {
        if (value instanceof Integer || value instanceof Long) {
            long amount = ((Number) value).longValue();
            if (amount > 0 && amount <= 99_999_999_999L) return amount;
        }
        throw new IllegalArgumentException();
    }

    @ResponseStatus(HttpStatus.BAD_REQUEST)
    @ExceptionHandler({IllegalArgumentException.class, HttpMessageNotReadableException.class})
    Map<String, String> invalid() {
        return Map.of("message", "请核对请求字段、报账分类及金额。金额须为正整数分，最多 11 位。");
    }
}
