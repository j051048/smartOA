package cn.campus.office.reimbursement;

import java.util.List;

/** One immutable round. A returned claim must be resubmitted as a new round. */
public record ApprovalRound(Stage stage) {
    public enum Stage {
        DEPARTMENT("部门负责人"), FINANCE("财务人员"), SUPERVISOR("分管领导"), PRINCIPAL("校领导"),
        RETURNED("退回经办人"), APPROVED("已终审");
        final String label;
        Stage(String label) { this.label = label; }
    }

    private static final List<Stage> ORDER = List.of(
        Stage.DEPARTMENT, Stage.FINANCE, Stage.SUPERVISOR, Stage.PRINCIPAL);

    public static List<String> steps() {
        return ORDER.stream().map(s -> s.label).toList();
    }

    public static ApprovalRound start() {
        return new ApprovalRound(ORDER.getFirst());
    }

    // Never derive the actor's stage from a caller-supplied role. Actual assignment
    // and persistence are deliberately outside this domain operation.
    public ApprovalRound decide(Stage assignedStage, boolean accept) {
        int current = ORDER.indexOf(stage);
        if (current == -1 || assignedStage != stage) throw new IllegalStateException("非当前审批节点");
        if (!accept) return new ApprovalRound(Stage.RETURNED);
        return new ApprovalRound(current + 1 == ORDER.size() ? Stage.APPROVED : ORDER.get(current + 1));
    }
}
