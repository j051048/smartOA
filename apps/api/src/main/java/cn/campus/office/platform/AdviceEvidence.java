package cn.campus.office.platform;

import java.text.Normalizer;
import java.util.*;
import java.util.regex.Pattern;
import cn.campus.office.ai.CampusAiProvider.Field;
import cn.campus.office.ai.CampusAiProvider.Fact;
import static cn.campus.office.ai.CampusAiProvider.Field.*;
import static cn.campus.office.ai.CampusAiProvider.Fact.*;

/** Project the existing, authorized checks. Only field, fact and fixed signals may reach a provider. */
final class AdviceEvidence {
    private AdviceEvidence() {}
    record Hint(Field field, Fact fact, List<String> signals, String title, String detail, String action,
                boolean warning, Integer page) {
        Hint { signals=List.copyOf(signals); }
    }

    // contract_runtime.select_evidence/assess has already selected and bound the passages.
    // Match only complete phrases within one referenced line. Never concatenate unrelated clauses.
    private record Cue(String code, Pattern phrase) {
        Cue(String code,String phrase) { this(code,Pattern.compile(phrase)); }
    }
    private static final List<Cue> CUES=List.of(
        new Cue("negated","不得|禁止|不可(?!抗力)|不能|无权|不允许|不享有|不免除|不予免责|不再享有|不应|并非|无须支付|无需支付"),
        new Cue("conditional","除非|除外|不可抗力|但书|过错|例外|另有约定"),
        new Cue("unilateral","单方|最终解释权|随时解除|自行决定"),
        new Cue("liability_waiver","免[除责于]|不承担|不负[责担]|概不|不赔偿|无需承担"),
        new Cue("liability_cap","责任上限|赔偿上限|仅承担|赔偿.{0,8}(?:限于|不超过)"),
        new Cue("deemed_acceptance","(?:视为|视同|默认).{0,6}(?:验收|合格)|逾期.{0,8}(?:无异议|自动通过)"),
        new Cue("advance_payment","预付|先款后货|验收前.{0,8}(?:支付|付清|付款)|(?:付款|支付|付清).{0,8}(?:后|再).{0,5}验收|不以验收"),
        new Cue("after_acceptance","验收(?:合格|通过|完成|确认)?后.{0,10}(?:付款|支付|付清)"),
        new Cue("full_payment","全款|全额|付清|100%|百分之百"),
        new Cue("late_charge","滞纳金|违约金|罚息|逾期利息"),
        new Cue("warranty_excluded","无(?:任何)?(?:质保|保修)|不(?:提供|负责|予)(?:免费)?(?:质保|保修)")
    );

    static List<Hint> contract(ContractReview.Document doc,long claimCents,boolean multiple) {
        var a=doc.analysis();
        if(!"ready".equals(doc.state()) || a==null || !a.valid(doc.pages())) {
            boolean waiting=Set.of("running","not_run").contains(doc.state());
            return List.of(new Hint(QUALITY,waiting?PENDING:UNCERTAIN,List.of("missing_evidence"),
                "合同证据待核实","尚无完整、可定位的合同识别结果。","等待识别完成，或对照原件逐项人工复核。",!waiting,null));
        }
        String role=switch(a.schoolRole()) { case "A" -> "school_a"; case "B" -> "school_b"; default -> "school_unknown"; };
        var hints=new ArrayList<Hint>();
        if(role.equals("school_unknown")) hints.add(new Hint(PARTY,UNCERTAIN,List.of(role),
            "校方身份待确认","付款、验收和赔偿义务取决于学校在合同中的身份。","先核对签章页和甲乙方名称，再判断各项责任。",true,null));
        for(var finding:a.findings()) {
            Field field=switch(finding.code()) {
                case "imbalance","exemption" -> LIABILITY;
                case "payment" -> PAYMENT_TERMS;
                case "acceptance" -> ACCEPTANCE;
                case "warranty" -> DEADLINE;
                default -> CONTRACT; // jurisdiction, exact six codes checked by Analysis.valid
            };
            Fact fact=switch(finding.level()) {
                case "high" -> HIGH_RISK; case "medium" -> WARNING; case "low" -> REQUIRED; default -> UNCERTAIN;
            };
            var evidence=finding.evidence();
            var flags=new LinkedHashSet<>(List.of(finding.code(),role));
            if(evidence.isEmpty()) flags.add("missing_evidence");
            if(evidence.stream().anyMatch(e->e.confidence()<0.85)) flags.add("low_confidence");
            if(fact==REQUIRED) flags.add("low_attention");
            var lines=evidence.stream().map(e->Normalizer.normalize(e.text(),Normalizer.Form.NFKC)
                .replaceAll("(?U)\\s+","")).distinct().toList();
            for(var cue:CUES) if(lines.stream().anyMatch(s->cue.phrase.matcher(s).find())) flags.add(cue.code);
            if(finding.code().equals("jurisdiction") && !role.equals("school_unknown")) {
                String other=role.equals("school_a")?"乙方":"甲方";
                if(lines.stream().anyMatch(s->s.contains(other+"所在地") || s.contains(other+"住所地") ||
                    s.contains(other+"指定"))) flags.add("counterparty_venue");
            }
            String level=switch(fact) { case HIGH_RISK -> "高风险"; case WARNING -> "中风险";
                case REQUIRED -> "低关注"; default -> "待核对"; };
            // Local reasoning and suggestions are displayed only to authorized viewers of this contract.
            String detail=finding.reason();
            if(flags.contains("negated")) detail="条款含否定表述，请先核实限制的是哪项权利或义务。"+detail;
            else if(flags.contains("deemed_acceptance") && field==ACCEPTANCE)
                detail="条款涉及默认验收，请确认异议期限和书面通知方式。"+detail;
            hints.add(new Hint(field,fact,flags.stream().limit(8).toList(),finding.title()+" · "+level,
                detail,finding.suggestion(),fact==HIGH_RISK || fact==WARNING,
                evidence.isEmpty()?null:evidence.getFirst().page()));
        }
        if(multiple || a.amountCents()!=null && a.amountCents()!=claimCents)
            hints.add(new Hint(AMOUNT,multiple?REQUIRED:CONFLICT,List.of(multiple?"multiple_contracts":"contract_amount_mismatch"),
                "本期应付金额",multiple?"多份合同共同报账，不能用单份合同总额判断差额。":"合同总额与本次报账金额不一致，可能涉及分期付款。",
                "按付款节点核对累计已付金额、本期应付金额和验收进度。",!multiple,null));
        return ordered(hints);
    }

    private static List<Hint> ordered(List<Hint> hints) {
        return hints.stream().sorted(Comparator.comparingInt(h->h.fact()==HIGH_RISK?0:h.warning()?1:
            h.fact()==REQUIRED?3:2)).toList();
    }

    static List<Hint> voucher(FinanceReview.Result bill) {
        var hints=new ArrayList<Hint>();
        if(Set.of("running","not_run").contains(bill.status()))
            hints.add(new Hint(QUALITY,PENDING,List.of("missing_evidence"),"票据识别待完成",
                "当前结果尚未覆盖全部票据。","完成识别后重新核对，或逐份查验原件。",false,null));
        // One representative per check, even if hundreds of lines trigger the same rule.
        var seen=new HashSet<String>();
        for(var issue:bill.issues()) {
            boolean warning="warning".equals(issue.level());
            if(!seen.add(issue.code()+"/"+warning)) continue;
            int index=0;
            Integer page=null;
            for(int i=0;i<bill.documents().size();i++) {
                var doc=bill.documents().get(i);
                if(!Objects.equals(doc.id(),issue.attachmentId())) continue;
                index=i+1;
                if(issue.page()!=null && issue.page()>0 && issue.page()<=doc.pages()) page=issue.page();
                break;
            }
            var check=explain(issue.code(),bill);
            hints.add(new Hint(check.field,warning?check.fact:UNCERTAIN,List.of(check.signal),
                (index>0?"附件 "+index+" · ":"")+check.title,check.detail,check.action,warning,page));
        }
        if(bill.editVersion()>0) hints.add(new Hint(MATERIAL,REQUIRED,List.of("manual_correction"),
            "核对已修正字段","本次核算已采用保存后的修正值。","对比原件和修改前后记录，确认修正原因及重算结果。",false,null));
        long receipts=bill.documents().stream().filter(d->"receipt".equals(d.kind()) ||
            Set.of("receipt","acceptance").contains(d.declared())).count();
        if(receipts>0) hints.add(new Hint(SIGNATURE,REQUIRED,List.of("verify_signature"),
            "签收凭证逐份核验","共 "+receipts+" 份签收或验收相关材料，识别结果不能确认签字真实性。",
            "逐份核对签收人、日期、数量和实收情况，在财务核验区记录结论。",false,null));
        if(hints.isEmpty()) hints.add(new Hint(INVOICE,REQUIRED,List.of("manual_check"),
            "票据仍需人工审核","现有检查没有列出票据异常。","复核发票号码、抬头、金额和原件真实性。",false,null));
        return ordered(hints);
    }

    private record Check(Field field,Fact fact,String signal,String title,String detail,String action) {}
    // Only exact known codes pass through. OCR notes may contain names, original text and values.
    private static Check explain(String code,FinanceReview.Result bill) {
        return switch(code) {
            case "duplicate_file","duplicate_text","duplicate_invoice","own_duplicate" ->
                new Check(code.equals("duplicate_invoice")?INVOICE:MATERIAL,WARNING,code,"疑似重复报账",
                    switch(code) {
                        case "duplicate_file" -> "同一份原件在比对范围内重复出现。";
                        case "duplicate_text" -> "识别文字相同，仍需排除同版式或重复扫描。";
                        default -> "发票号码或凭证与已有材料重合。";
                    },"核验原件、代码和号码，区分重复上传、分批核销与重复报销。");
            case "invoice_amount_mismatch","receipt_amount_mismatch","document_amount_mismatch" ->
                new Check(AMOUNT,CONFLICT,code,"合计金额不一致",switch(code) {
                    case "invoice_amount_mismatch" -> "发票合计与报账金额不符，请检查漏票或混入其他发票。";
                    case "receipt_amount_mismatch" -> "签收单合计与报账金额不符，请检查部分到货或分批报账。";
                    default -> "发票与签收单合计不符，请核对开票范围和实收范围。";
                },"分别汇总发票和签收单，再与本次报账金额核对，避免把同一支出计算两次。");
            case "unit_price_at_or_above_limit","line_amount_at_or_above_limit" ->
                new Check(AMOUNT,WARNING,code,"明细达到预警值","本单按"+bill.thresholdBasis().label+"判断，达到 "+
                    FinanceReview.yuan(bill.thresholdCents())+" 元即提示。","核实数量、计价单位与小数点，按原件确认是否需要说明。");
            case "quantity_mismatch","item_names_differ" -> new Check(RECEIPT,CONFLICT,code,"开票与签收明细待核对",
                code.equals("quantity_mismatch")?"相同品名的开票数量与签收数量不一致。":"两类凭证的品名未能完全对应。",
                "统一规格和计量单位，排查箱与件换算、别名、退货及分批签收。");
            case "line_tax_mismatch","tax_sum_mismatch","lines_tax_mismatch","missing_tax" ->
                new Check(AMOUNT,CONFLICT,code,"税额勾稽待核实","税额缺失或税率、税额、合计之间存在差异。",
                    "按行核对税率和舍入，再核对未税金额加税额是否等于价税合计，缺失税额不可直接按零计算。");
            case "line_amount_mismatch","lines_total_mismatch","missing_total","missing_line_amount","missing_unit_price",
                 "ambiguous_amount","price_precision","incomplete_totals" -> new Check(AMOUNT,CONFLICT,code,
                "明细金额待重算","明细与合计未能核平，或识别字段不足以完成金额核算。","按原件核对数量、单价、折扣、税额和行合计，修正识别误差后重算。");
            case "invalid_date","ambiguous_metadata" -> new Check(DATE,UNCERTAIN,code,"票据日期待确认",
                "识别日期无效或存在多个候选日期。","区分开票、送货与签收日期，对照原件逐项核实。");
            case "history_incomplete","invoice_number_format","missing_number","ambiguous_number" ->
                new Check(INVOICE,UNCERTAIN,code,"票号查重范围有限","部分票号或历史识别结果不足以完成比对。",
                    "对照原件核实发票代码和号码，补查历史报账记录。");
            case "abnormal_invoice" -> new Check(INVOICE,WARNING,code,"票据状态异常",
                "识别到红字或作废标记。","核验票据状态及对应的原票、冲销记录。");
            case "mixed_documents","kind_mismatch","unknown_kind" -> new Check(MATERIAL,WARNING,code,
                "材料分类待核实","上传类别与票面内容未能一一对应。","检查混扫和误分类，必要时退回分件上传。");
            case "recognition_failed","low_confidence","missing_evidence","no_documents",
                 "missing_rows","incomplete_row","ocr_joined_columns" ->
                new Check(QUALITY,UNCERTAIN,code,"票据识别依据不足","部分凭证未可靠识别或无法定位原文。",
                    "检查清晰度、完整页码与方向，必要时请经办人补传原件。");
            default -> new Check(QUALITY,UNCERTAIN,"manual_check","其他核验事项",
                "系统仍有需要人工核实的票据提示。","对照票据复核清单和原件逐项检查。");
        };
    }
}
