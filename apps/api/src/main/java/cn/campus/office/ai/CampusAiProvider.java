package cn.campus.office.ai;

import java.time.Duration;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/** Internal SPI. Adapters must enforce the supplied deadline and reject unknown response fields. */
@FunctionalInterface
public interface CampusAiProvider {
    enum Task { CLAIM_GUIDE, INVOICE, RECEIPT, CONTRACT, SUPPLEMENT }
    enum Field {
        CATEGORY, AMOUNT, DATE, PARTY, PROJECT, SIGNATURE, PAYMENT_TERMS,
        MATERIAL, APPROVAL, ACCEPTANCE, DEADLINE, LIABILITY, INVOICE, RECEIPT, CONTRACT, BUDGET, QUALITY
    }
    enum Fact { MISSING, UNCERTAIN, CONFLICT, REQUIRED, PENDING, WARNING, HIGH_RISK }
    enum Advice {
        CONFIRM, COMPARE_ORIGINAL, REQUEST_SUPPLEMENT, REQUEST_REVIEW,
        VERIFY_AMOUNT, VERIFY_PARTIES, VERIFY_DATE, VERIFY_SIGNATURE, CHECK_DUPLICATE,
        CLARIFY_PAYMENT, CLARIFY_DEADLINE, CLARIFY_ACCEPTANCE, CLARIFY_LIABILITY,
        CHECK_BUDGET, CONFIRM_POLICY, ADD_APPROVAL, ADD_INVOICE, ADD_RECEIPT, ADD_CONTRACT, REPLACE_SCAN
    }

    // Equivalent to the accounting agent's planner.project/resolve. The model can only
    // select an offered local template. It cannot issue a decision or create a new tool call.
    static boolean allowed(Field field, Advice action) {
        if (field == null || action == null) return false;
        return switch (action) {
            case CONFIRM, COMPARE_ORIGINAL, REQUEST_SUPPLEMENT, REQUEST_REVIEW -> true;
            case VERIFY_AMOUNT -> field == Field.AMOUNT || field == Field.INVOICE || field == Field.RECEIPT;
            case VERIFY_PARTIES -> field == Field.PARTY || field == Field.CONTRACT;
            case VERIFY_DATE -> field == Field.DATE || field == Field.DEADLINE;
            case VERIFY_SIGNATURE -> field == Field.SIGNATURE || field == Field.RECEIPT || field == Field.ACCEPTANCE;
            case CHECK_DUPLICATE -> field == Field.INVOICE || field == Field.RECEIPT
                    || field == Field.MATERIAL || field == Field.AMOUNT;
            case CLARIFY_PAYMENT -> field == Field.PAYMENT_TERMS;
            case CLARIFY_DEADLINE -> field == Field.DEADLINE;
            case CLARIFY_ACCEPTANCE -> field == Field.ACCEPTANCE;
            case CLARIFY_LIABILITY -> field == Field.LIABILITY || field == Field.CONTRACT;
            case CHECK_BUDGET -> field == Field.BUDGET || field == Field.PROJECT || field == Field.AMOUNT;
            case CONFIRM_POLICY -> field == Field.CATEGORY || field == Field.MATERIAL || field == Field.APPROVAL;
            case ADD_APPROVAL -> field == Field.APPROVAL;
            case ADD_INVOICE -> field == Field.INVOICE;
            case ADD_RECEIPT -> field == Field.RECEIPT;
            case ADD_CONTRACT -> field == Field.CONTRACT;
            case REPLACE_SCAN -> field == Field.QUALITY || field == Field.INVOICE || field == Field.RECEIPT
                    || field == Field.MATERIAL || field == Field.CONTRACT;
        };
    }

    // Deliberately no free text, file references, amounts, IDs or model instructions.
    record Request(Task task, Map<Field, Fact> facts, Map<Field, List<String>> signals) {
        public Request(Task task, Map<Field, Fact> facts) { this(task, facts, Map.of()); }
        public Request {
            Objects.requireNonNull(task);
            facts = Map.copyOf(facts);
            if (facts.isEmpty() || !facts.keySet().stream().allMatch(Field.class::isInstance)
                    || !facts.values().stream().allMatch(Fact.class::isInstance))
                throw new IllegalArgumentException("Invalid input fields");
            var copy = new EnumMap<Field, List<String>>(Field.class);
            for (var entry : signals.entrySet()) {
                var codes = List.copyOf(entry.getValue());
                if (!facts.containsKey(entry.getKey()) || codes.size() > 8
                        || codes.stream().anyMatch(c -> !c.matches("[a-z][a-z0-9_]{0,47}")))
                    throw new IllegalArgumentException("Invalid evidence codes");
                copy.put(entry.getKey(), codes);
            }
            signals = Map.copyOf(copy);
        }

        public boolean allows(Field field, Advice action) {
            if (!allowed(field, action) || !facts.containsKey(field)) return false;
            var codes = signals.getOrDefault(field, List.of());
            if (action == Advice.COMPARE_ORIGINAL || action == Advice.REQUEST_REVIEW) return true;
            if (codes.contains("negated") || codes.contains("missing_evidence") || codes.contains("low_confidence"))
                return false;
            if (action == Advice.REPLACE_SCAN)
                return codes.stream().anyMatch(c -> List.of("recognition_failed", "missing_rows",
                        "incomplete_row", "ocr_joined_columns", "blurred", "illegible", "unreadable").contains(c));
            return switch (action) {
                case ADD_APPROVAL, ADD_INVOICE, ADD_RECEIPT, ADD_CONTRACT -> facts.get(field) == Fact.MISSING;
                case CHECK_DUPLICATE -> codes.stream().anyMatch(c -> c.startsWith("duplicate_"));
                default -> true;
            };
        }
    }
    record Proposal(Map<Field, Advice> advice, int inputTokens, int outputTokens) {
        public Proposal { advice = Map.copyOf(advice); }
    }

    /** The response envelope reported verified usage, but the advice itself is unsafe or incomplete. */
    final class InvalidAdvice extends java.io.IOException {
        final int inputTokens, outputTokens;
        InvalidAdvice(int inputTokens, int outputTokens) {
            this.inputTokens = inputTokens;
            this.outputTokens = outputTokens;
        }
    }

    /** Optional routing metadata. Plain test providers stay single-target and cannot accept arbitrary model IDs. */
    interface Routed extends CampusAiProvider {
        CampusAiGateway.Slot slot(String code);
        List<String> models(String code);
        boolean available(String code, String model);
        Proposal suggest(String code, String model, Request request, Duration timeout) throws Exception;
        @Override default boolean available() { return available("default", ""); }
        @Override default Proposal suggest(Request request, Duration timeout) throws Exception {
            return suggest("default", "", request, timeout);
        }
    }

    default boolean available() { return true; }
    Proposal suggest(Request request, Duration timeout) throws Exception;
}
