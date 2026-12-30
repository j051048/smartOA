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
        return advance(List.of(1,2,3,4));
    }

    /** Called only after all required signatures in the current role have been collected. */
    public ApprovalRound advance(List<Integer> route) {
        int current=route.indexOf(stage.ordinal()+1);
        if(current<0 || !route.containsAll(List.of(1,2)) || route.getLast()>4 || route.getFirst()!=1
            || !route.equals(route.stream().distinct().sorted().toList())) throw new IllegalStateException("无效审批路径");
        return new ApprovalRound(current+1==route.size()?Stage.APPROVED:ORDER.get(route.get(current+1)-1));
    }
}
