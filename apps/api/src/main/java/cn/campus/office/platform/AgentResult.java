package cn.campus.office.platform;

import java.math.BigDecimal;
import java.text.Normalizer;
import java.util.*;
import java.util.regex.Pattern;
import cn.campus.office.reimbursement.MaterialPolicy;
import static cn.campus.office.platform.FinanceReview.yuan;

/** The center renders the same versioned policies and evidence as the in-form helpers. */
record AgentResult(List<String> lines,String error) {
    static AgentResult fail(String message) { return new AgentResult(List.of(),message); }
    private static final Pattern MONEY=Pattern.compile(
        "(?<![0-9.,+\\-])([0-9]{1,9}(?:,[0-9]{3})*(?:\\.[0-9]{1,2})?)\\s*(万?)\\s*元");
    private static final Map<String,String> LABELS=Map.of("procurement","采购","repair","维修","rental","设备租赁","service","服务","travel","差旅");
    static Long amount(String text) {
        var found=MONEY.matcher(Normalizer.normalize(text,Normalizer.Form.NFKC).replaceAll("(?<![0-9]),"," "));
        if(!found.find()) return null;
        var value=new BigDecimal(found.group(1).replace(",","")).movePointRight(found.group(2).isEmpty()?2:6);
        if(found.find() || value.signum()<=0 || value.compareTo(BigDecimal.valueOf(MaterialPolicy.MAX_CENTS))>0) return null;
        return value.longValueExact();
    }
    static String category(String text) {
        Set<String> hits=new HashSet<>();
        if(text.matches("(?s).*(差旅|出差|车票|机票|住宿费).*")) hits.add("travel");
        if(text.matches("(?s).*(维修|修理|报修|维护费).*")) hits.add("repair");
        if(text.matches("(?s).*(租赁|租用|租金).*")) hits.add("rental");
        if(text.matches("(?s).*(采购|购买|购置|采买|买了).*")) hits.add("procurement");
        if(hits.isEmpty() && text.matches("(?s).*(服务|培训费|咨询费|劳务).*")) hits.add("service");
        return hits.size()==1?hits.iterator().next():null;
    }
    static AgentResult guide(MaterialCatalog catalog,String text) {
        Long cents=amount(text);
        if(cents==null) return fail("请填写一笔明确的正数金额并带上“元”，例如采购实验用品 1260 元。");
        var code=category(text);
        if(code==null) return fail("请明确一项报账类别，可选采购、维修、设备租赁、服务或差旅。");
        var preview=catalog.preview(code,cents);
        var rows=new ArrayList<String>();
        rows.add(LABELS.get(code)+" · "+yuan(cents)+" 元");
        rows.add(preview.policyName()+" · 版本 "+preview.ruleVersion());
        for(var r:preview.requirements()) {
            if(r.max()==0) continue;
            rows.add((r.min()==0?"选交":"必交")+" · "+r.label()+" "+(r.min()==r.max()?r.min():Math.max(1,r.min())+" 至 "+r.max())+" 份");
        }
        rows.add("审批顺序 · "+String.join(" → ",preview.approvalSteps()));
        rows.addAll(preview.notices());
        return new AgentResult(rows,"");
    }

    private static void line(List<String> rows,String name,String value) {
        if(value!=null && !value.isBlank()) rows.add(name+" · "+value);
    }
    static AgentResult document(String code,PreflightEngine.Extraction doc,RiskPolicies.Policy rules) {
        return document(code,doc,rules,false);
    }
    static AgentResult document(String code,PreflightEngine.Extraction doc,RiskPolicies.Policy rules,boolean red) {
        var rows=new ArrayList<String>();
        if(code.equals("contract")) {
            var c=doc.contract();
            if(c==null || (c.partyA()==null && c.partyB()==null && c.amountCents()==null &&
                c.findings().stream().allMatch(f->f.evidence().isEmpty()))) return fail("未识别到有效的合同信息，请核对材料。");
            line(rows,"甲方",c.partyA());
            line(rows,"乙方",c.partyB());
            if(c.amountCents()!=null) rows.add("合同金额 · "+yuan(c.amountCents())+" 元");
            for(var f:c.findings()) {
                var level=switch(f.level()) { case "high" -> "较高风险"; case "medium" -> "需关注";
                    case "manual" -> "待核实"; default -> "未明确命中"; };
                String page=f.evidence().isEmpty()?"":" · 第 "+f.evidence().getFirst().page()+" 页";
                rows.add(f.title()+" · "+level+page+" · "+f.reason()+(f.suggestion().isBlank()?"":" "+f.suggestion()));
            }
            rows.addAll(c.notices());
        } else {
            var v=doc.voucher();
            if(v==null || !code.equals(v.kind()) || (v.number()==null && v.totalCents()==null && v.lines().isEmpty()))
                return fail("未识别到与所选类型相符的票据，请确认原件并重新上传。");
            line(rows,"编号",v.number());
            line(rows,"日期",v.date());
            line(rows,"购买方",v.buyer());
            line(rows,"销售方",v.seller());
            if(v.totalCents()!=null) rows.add("合计 · "+yuan(v.totalCents())+" 元");
            for(var item:v.lines().stream().limit(12).toList()) {
                String quantity=item.quantity()==null?"":" · 数量 "+item.quantity();
                String unit=item.unitPriceCents()==null?"":" · 单价 "+yuan(item.unitPriceCents())+" 元";
                String amount=item.amountCents()==null?"":" · 金额 "+yuan(item.amountCents())+" 元";
                rows.add("第 "+item.page()+" 页 · "+item.name()+quantity+unit+amount);
            }
            if(v.lines().size()>12) rows.add("共 "+v.lines().size()+" 项，仅展示前 12 项。");
            var source=new FinanceReview.Source(1,"",code,"ready",null,null,false,v);
            var result=FinanceReview.evaluate(0,rules.thresholdCents(),rules.thresholdBasis(),List.of(source),List.of());
            var issues=MaterialPreviewApi.visibleIssues(result,0);
            if(red && v.evidence().stream().anyMatch(e->"红字金额".equals(e.field()))) {
                v.evidence().stream().filter(e->"红字金额".equals(e.field())).forEach(e->line(rows,"红字金额",e.value()+" 元"));
                issues=issues.stream().filter(i->!i.code().equals("missing_total")).toList();
            }
            issues.stream().limit(10).forEach(i->line(rows,"提示",i.message()));
            if(issues.size()>10) rows.add("另有 "+(issues.size()-10)+" 条提示，请在报账预审中核对。");
        }
        rows.add("请对照原件核实，最终以人工审核为准。");
        return new AgentResult(rows,"");
    }
}
