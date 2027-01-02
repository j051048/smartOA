package cn.campus.office.platform;

import java.util.*;
import cn.campus.office.ai.CampusAiProvider.*;
import cn.campus.office.platform.AdviceEvidence.Hint;

/** The model gets only task, fact and evidence codes. Display strings stay on the same side as the claim. */
record AdvicePlan(String scene,Task task,String revision,List<Hint> hints,boolean enabled,String blockedReason) {
    record Item(String title,String detail,String action,String level,Integer page) {}
    record Report(String scene,String source,String state,String message,List<Item> items,boolean manualReview,
                  Long adviceId,String rating,String reason) {
        Report withFeedback(long adviceId,String rating,String reason) {
            if(!"llm".equals(source) || !"ready".equals(state)) return this;
            return new Report(scene,source,state,message,items,manualReview,adviceId,rating,reason);
        }
    }

    AdvicePlan(String scene,Task task,String revision,List<Hint> hints,boolean enabled) {
        this(scene,task,revision,hints,enabled,null);
    }

    AdvicePlan {
        hints=List.copyOf(hints);
        if(blockedReason!=null) enabled=false;
    }

    Request project() {
        var facts=new EnumMap<Field,Fact>(Field.class);
        var signals=new EnumMap<Field,List<String>>(Field.class);
        for(var hint:hints) {
            // Use the same representative as render(). Never combine a clause with an unrelated negation.
            var prior=facts.get(hint.field());
            if(prior!=null && priority(prior)>=priority(hint.fact())) continue;
            facts.put(hint.field(),hint.fact());
            signals.put(hint.field(),hint.signals());
        }
        return new Request(task,facts,signals);
    }

    private static int priority(Fact fact) {
        return switch(fact) {
            case HIGH_RISK -> 7; case CONFLICT -> 6; case MISSING -> 5; case WARNING -> 4;
            case UNCERTAIN -> 3; case PENDING -> 2; case REQUIRED -> 1;
        };
    }

    Report unavailable() {
        return local(blockedReason==null?"本次使用本地规则，请结合原件人工核对。":blockedReason);
    }
    Report local(String reason) { return render("fallback",reason,Map.of()); }
    Report pending() { return render("pending","正在分析，先按本地规则核对。可继续办理。",Map.of()); }
    Report resolved(Request request,Map<Field,Advice> actions) {
        if(actions==null || !actions.keySet().equals(request.facts().keySet()) || actions.entrySet().stream().anyMatch(e->!request.allows(e.getKey(),e.getValue())))
            return local("模型建议未通过核验，已保留本地核对清单。");
        return render("ready","模型建议已按本地依据核验，仅供人工复核。",actions);
    }
    private Report render(String state,String message,Map<Field,Advice> actions) {
        var items=new ArrayList<Item>();
        var done=EnumSet.noneOf(Field.class);
        var strongest=actions.isEmpty()?Map.<Field,Fact>of():project().facts();
        for(var h:hints) {
            var action=h.action();
            var extra=actions.get(h.field());
            if(extra!=null && h.fact()==strongest.get(h.field()) && done.add(h.field()))
                action+=" 模型建议："+explain(extra);
            items.add(new Item(h.title(),h.detail(),action,h.warning()?"warning":"info",h.page()));
        }
        return new Report(scene,actions.isEmpty()?"rule":"llm",state,message,List.copyOf(items),true,null,null,null);
    }

    // The response never replaces a rule or supplies new facts, evidence coordinates or approval decisions.
    private static String explain(Advice action) {
        return switch(action) {
            case CONFIRM -> "逐项核对后再确认，存疑处保留说明。";
            case COMPARE_ORIGINAL -> "对照原件上下文，重点检查限定条件和漏识别的内容。";
            case REQUEST_SUPPLEMENT -> "按已发布清单核对缺口，向经办人说明需要补充的依据。";
            case REQUEST_REVIEW -> "请相关负责人复核并记录判断依据。";
            case VERIFY_AMOUNT -> "区分本次应付金额和累计金额，按明细重算并核对差额。";
            case VERIFY_PARTIES -> "核对合同签约方、开票方与实际收款方，委托收款需核实授权。";
            case VERIFY_DATE -> "按事前审批、履约、验收及开票的先后顺序核查日期。";
            case VERIFY_SIGNATURE -> "核实签字人身份、签收日期及其授权范围。";
            case CHECK_DUPLICATE -> "核对是否重复上传或重复申报，避免同一凭证重复计入。";
            case CLARIFY_PAYMENT -> "逐笔对应付款节点与交付凭证，确认验收不合格时能否暂停付款。";
            case CLARIFY_DEADLINE -> "明确期限从何时起算、到期日及延期责任。";
            case CLARIFY_ACCEPTANCE -> "核实异议期限，写明验收标准、整改和复验方式。";
            case CLARIFY_LIABILITY -> "对照双方违约责任、免责条件与争议解决条款，必要时请法务复核。";
            case CHECK_BUDGET -> "核对项目归属和可用额度，提交前再以预算系统为准。";
            case CONFIRM_POLICY -> "核对适用的制度版本和金额档，临界金额请财务确认。";
            case ADD_APPROVAL -> "核对事前审批版本、批准时间和金额上限。";
            case ADD_INVOICE -> "补入有效发票后，核对价税合计与本次报账金额。";
            case ADD_RECEIPT -> "补入可辨认的签收凭据，检查品名、数量与签字。";
            case ADD_CONTRACT -> "按本档要求补充合同，检查签章及附件页是否完整。";
            case REPLACE_SCAN -> "检查遮挡、反光和缺页，必要时换件后重新识别。";
        };
    }
}
