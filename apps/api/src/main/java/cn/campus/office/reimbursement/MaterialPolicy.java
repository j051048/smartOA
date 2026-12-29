package cn.campus.office.reimbursement;

import java.util.List;
import org.springframework.stereotype.Service;

@Service
public class MaterialPolicy {
    public static final List<String> CATEGORIES = List.of("procurement", "repair", "rental", "service", "travel");
    public static final long MAX_CENTS = 99_999_999_999L;
    private static final long TEN_THOUSAND = 1_000_000L;
    private static final long HUNDRED_THOUSAND = 10_000_000L;

    public record Preview(String category, long amountCents, String band, boolean reviewRequired,
                          boolean canSubmit, List<String> notices, List<String> approvalSteps) {}

    public List<String> formalNotices(long fromCents,long toCents,boolean confirmed) {
        return List.of("正式制度适用金额为 " + java.math.BigDecimal.valueOf(fromCents,2)
            + " 至 " + java.math.BigDecimal.valueOf(toCents,2) + " 元，含起止金额。",
            confirmed ? "此档已确认。提交及退回重提时按最新版本核验材料，每份附件只归一种材料，整单最多 8 份。"
                : "此档尚未确认，仅可保存草稿。请联系财务核定清单后再提交。");
    }

    public Preview preview(String category, long cents) {
        if (!CATEGORIES.contains(category) || cents < 1 || cents > MAX_CENTS) {
            throw new IllegalArgumentException();
        }
        String band;
        String guidance;
        if (cents == TEN_THOUSAND || cents == HUNDRED_THOUSAND) {
            band = "boundary";
            guidance = "金额恰好为 1 万元或 10 万元，所属档位请向财务确认。";
        } else if (cents < TEN_THOUSAND) {
            band = "below_10000";
            guidance = "金额低于 1 万元，附加材料按学校现行制度核对。";
        } else if (cents < HUNDRED_THOUSAND) {
            band = "from_10000_to_100000";
            guidance = "请核对 A、B、C 版事前申请单和会议纪要的适用条件，具体分档待财务确认。";
        } else {
            band = "above_100000";
            guidance = "金额高于 10 万元，附加材料按学校现行制度核对。";
        }
        return new Preview(category, cents, band, true, false,
            List.of(guidance, "请按当前试点清单准备材料，每份附件只对应一种材料，整单最多 8 份，内容由审批人核对。"),
            ApprovalRound.steps());
    }
}
