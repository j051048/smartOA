package cn.campus.office.platform;

import java.util.*;
import cn.campus.office.ai.CampusAiProvider.*;
import cn.campus.office.platform.AdviceEvidence.Hint;
import static cn.campus.office.platform.FinanceReview.yuan;

/** Teacher projections use the published checklist and the applicant's own return notice only. */
final class AdviceMaterials {
    private AdviceMaterials() {}
    static Field field(String code) {
        return switch(code) {
            case "invoice" -> Field.INVOICE;
            case "receipt","acceptance" -> Field.RECEIPT;
            case "contract" -> Field.CONTRACT;
            case "approval","application_a","application_b","application_c" -> Field.APPROVAL;
            default -> Field.MATERIAL;
        };
    }

    static List<Hint> guide(MaterialCatalog.Preview rule,List<String> materials,boolean budgets) {
        var hints=new ArrayList<Hint>();
        boolean locked=rule.formal() && !rule.confirmed();
        var codes=new ArrayList<>(List.of(rule.category(),rule.formal()?"formal_policy":"pilot_policy"));
        if(locked) codes.add("unconfirmed_policy");
        if(rule.amountCents()==rule.fromCents() || rule.amountCents()==rule.toCents()) codes.add("band_boundary");
        hints.add(new Hint(Field.CATEGORY,locked?Fact.PENDING:Fact.REQUIRED,codes,"适用清单 · V"+rule.ruleVersion(),
            rule.policyName()+"，本档 "+yuan(rule.fromCents())+" 至 "+yuan(rule.toCents())+" 元（含两端）。",
            locked?"此档尚未确认。请先保存草稿，联系财务核定。":"审批顺序为"+String.join(" → ",rule.approvalSteps())+"。",locked,null));
        var unused=new HashSet<>(materials);
        for(var req:rule.requirements()) {
            unused.remove(req.code());
            int n=Collections.frequency(materials,req.code());
            if(n<req.min()) {
                hints.add(missing(req.code(),req.label(),req.min(),n));
            } else if(n>req.max()) {
                hints.add(new Hint(field(req.code()),Fact.CONFLICT,List.of("too_many_files"),req.label()+"份数超限",
                    "已选 "+n+" 份，本档最多 "+req.max()+" 份。","核对是否重复选取或归类错误。",true,null));
            }
        }
        if(!unused.isEmpty()) hints.add(new Hint(Field.MATERIAL,Fact.CONFLICT,List.of("unexpected_kind"),
            "材料分类待调整","有材料不在当前金额档的清单内。","按最新清单重新选择分类，勿用其他材料代替必交件。",true,null));
        if(hints.size()==1) hints.add(new Hint(Field.MATERIAL,Fact.REQUIRED,List.of("count_met"),
            "已满足必交份数","份数检查不代表原件有效。","逐份核对上传预审、交易主体和签章。",false,null));
        if(budgets) hints.add(new Hint(Field.BUDGET,Fact.REQUIRED,List.of("budget_enabled"),
            "核对经费项目","草稿阶段不占用经费。","确认本次报账对应的年度、部门和项目。",false,null));
        return hints;
    }

    private static Hint missing(String code,String label,int min,int count) {
        // Only built-in codes can cross the provider boundary. Custom codes and labels stay local.
        String signal=switch(code) {
            case "invoice","receipt","acceptance","contract","approval","application_a","application_b",
                 "application_c","minutes" -> "missing_"+code;
            default -> "missing_material";
        };
        return new Hint(field(code),Fact.MISSING,List.of(signal),"还需 "+(min-count)+" 份"+label,
            "至少 "+min+" 份，当前 "+count+" 份。","补齐后选择对应分类，每份原件只计一次。",true,null);
    }

    static List<Hint> returned(ClaimAccess.Claim claim,MaterialCatalog.Preview rule) {
        var hints=new ArrayList<Hint>();
        String reason=claim.records().stream().filter(r->r.revision()==claim.revision() && "rejected".equals(r.decision()))
            .map(ClaimAccess.RecordItem::opinion).filter(Objects::nonNull).findFirst().orElse("");
        var actions=new LinkedHashSet<String>();
        var signals=new ArrayList<String>();
        if(reason.contains("签") || reason.contains("盖章")) {
            actions.add("核对签名、日期与盖章页"); signals.add("return_signature");
        }
        if(reason.contains("金额") || reason.contains("单价") || reason.contains("合计")) {
            actions.add("重算明细并核对本次金额"); signals.add("return_amount");
        }
        if(reason.contains("发票") || reason.contains("票据")) {
            actions.add("检查发票抬头、票面和对应明细"); signals.add("return_invoice");
        }
        if(reason.contains("合同")) {
            actions.add("核对签约主体和履约条款"); signals.add("return_contract");
        }
        if(reason.contains("缺页") || reason.contains("模糊") || reason.contains("不清")) {
            actions.add("重新上传完整清晰的原件"); signals.add("return_quality");
        }
        hints.add(new Hint(Field.MATERIAL,Fact.WARNING,signals,"先处理本次退回意见",
            "依据退回版本 V"+claim.revision()+" 的附件核对。编辑后请按当前清单重新检查。",
            actions.isEmpty()?"对照退回意见逐项补正，换件后等待重新预审。":String.join("，",actions)+"。",true,null));
        hints.addAll(guide(rule,claim.attachments().stream().map(ClaimAccess.Attachment::code).toList(),false));
        return hints;
    }

    // A sealed historical review is not an input to a new model call. This path only reads
    // the authorized current projection and never enqueues a material recheck.
    static AdvicePlan financeSupplement(String version,JointReview.Result result,boolean archived,boolean enabled) {
        var revision=version+result.editVersion()+"/"+result.token();
        boolean ready="ready".equals(result.status());
        if(ready && result.documents().stream().anyMatch(d->"ready".equals(d.state())))
            return new AdvicePlan("supplement",Task.SUPPLEMENT,revision,supplement(result),enabled);

        boolean running="running".equals(result.status());
        boolean changed=result.differentEngineCount()!=null;
        String reason=changed?result.differentEngineCount()+" 份材料的核验结果来自其他版本的识别引擎，当前联审无法沿用。本次未调用模型。"
            :running?"材料联合审核仍在进行，本次未调用模型。"
            :"当前没有可用的联合审核结果，缺少生成补正建议的依据。本次未调用模型。";
        var hint=new Hint(Field.QUALITY,running?Fact.PENDING:Fact.UNCERTAIN,List.of("missing_evidence"),
            archived?"核对归档时的审核记录":"核对材料联合审核",
            archived?"本单已归档，请以归档时的审核记录和原件为准。"
                :running?"请等待材料识别和联合核验完成。":"尚未取得当前版本的有效识别结果，无法据此判断是否缺件。",
            archived?"请在电子档案中查看封存记录。":changed?"请财务在 Web 端「材料联合审核」中重新核验，完成后再查看补正建议。"
                :running?"完成后刷新，再查看补正建议。"
                :"请财务在 Web 端「材料联合审核」中核对原件和核验状态。",!running,null);
        return new AdvicePlan("supplement",Task.SUPPLEMENT,revision,List.of(hint),false,reason);
    }

    static List<Hint> supplement(JointReview.Result result) {
        var hints=new ArrayList<Hint>();
        var countedGaps=new HashSet<List<Long>>();
        for(var c:result.requirements()) if(c.submitted()<c.min()) {
            hints.add(missing(c.code(),c.label(),c.min(),c.submitted()));
            countedGaps.add(result.documents().stream().filter(d->c.code().equals(d.code()))
                .map(JointReview.Document::id).toList());
        }
        // JointChecks uses the same code for a short count and for enough uploads but invalid originals.
        for(var f:new LinkedHashSet<>(result.findings())) {
            if(f.code().equals("joint_missing") && countedGaps.contains(f.attachments())) continue;
            Field field=switch(f.group()) {
                case "amount" -> Field.AMOUNT;
                case "party" -> Field.PARTY;
                case "date" -> Field.DATE;
                default -> f.code().equals("joint_contract")?Field.CONTRACT:Field.MATERIAL;
            };
            String action=switch(f.code()) {
                case "joint_duplicate" -> "核对附件是否重复，缺少的独立凭证需另行补齐。";
                case "joint_kind" -> "比对实际原件与申报分类，必要时退回重新归类。";
                case "joint_contract" -> "请财务查看对应合同的风险定位并完成人工复核。";
                case "joint_limit","joint_amount" -> "核算本期金额，分期付款时列明累计已付及本期应付。";
                case "joint_party" -> "核对供应单位与开票主体，有差异时请提供关系说明。";
                case "joint_date" -> "核实审批、履约和开票顺序，对异常日期补充说明。";
                default -> "核验对应原件，无法辨认时联系经办人补充清晰材料。";
            };
            String detail=f.message().length()<=2000?f.message():"本项内容较长，请在联合审核报告中查看完整差异。";
            hints.add(new Hint(field,"manual".equals(f.level())?Fact.UNCERTAIN:Fact.CONFLICT,List.of(f.code()),
                switch(field) {case AMOUNT -> "金额依据"; case PARTY -> "交易主体"; case DATE -> "时间顺序";
                    case CONTRACT -> "合同复核"; default -> "材料齐套";},detail,action,true,null));
        }
        if(hints.size()>64) {
            int remaining=hints.size()-63;
            hints.subList(63,hints.size()).clear();
            hints.add(new Hint(Field.MATERIAL,Fact.WARNING,List.of("manual_check"),"还有 "+remaining+" 项待核对",
                "此处仅列出前 63 项。","请打开联合审核报告逐项核对全部差异。",true,null));
        }
        if(hints.isEmpty()) hints.add(new Hint(Field.MATERIAL,Fact.REQUIRED,List.of("manual_check"),
            "复核材料原件","暂未获得明确的补件依据。","核对各份原件与识别进度，确认后再办理。",false,null));
        return hints;
    }
}
