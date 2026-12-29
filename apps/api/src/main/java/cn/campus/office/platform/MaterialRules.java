package cn.campus.office.platform;

import java.util.*;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.reimbursement.MaterialPolicy.*;

/** Inclusive ranges. Validate the entire matrix before a new version becomes visible. */
record MaterialRules(String name,List<Rule> rules) {
    record Requirement(String code,String label,int min,int max) {}
    private static final Set<String> APPLICATIONS=Set.of("application_a","application_b","application_c");
    record Rule(String category,long fromCents,long toCents,List<Requirement> requirements,boolean confirmed) {
        void check(List<String> codes) {
            if(codes.size()>8) throw invalid("整单最多 8 份附件");
            var counts=new HashMap<String,Integer>();
            for(String code:codes) counts.merge(code,1,Integer::sum);
            for(var item:requirements) {
                int count=counts.getOrDefault(item.code,0);
                if(count<item.min || count>item.max)
                    throw invalid("请核对「"+item.label+"」的份数，应为 "+item.min+" 至 "+item.max+" 份");
                counts.remove(item.code);
            }
            if(!counts.isEmpty()) throw invalid("附件的材料类型不在当前清单中");
        }
    }

    static MaterialRules pilot() {
        var proof=List.of(new Requirement("voucher","报账凭证",1,8));
        return new MaterialRules("本地试点 · 通用凭证",
            CATEGORIES.stream().map(c->new Rule(c,1,MAX_CENTS,proof,false)).toList());
    }
    @SuppressWarnings("unchecked")
    private static Fields object(Object raw) {
        if(!(raw instanceof Map<?,?> data)) throw invalid("请核对规则与材料格式");
        // JSON object keys are strings.
        return new Fields((Map<String,Object>)data);
    }
    private static int quantity(Fields f,String key,int lower) {
        if(f.data().get(key) instanceof Integer n && n>=lower && n<=8) return n;
        throw invalid("材料最少份数须为 0 至 8，最多份数须为 1 至 8 且不小于最少份数");
    }
    static MaterialRules parse(Fields body) {
        boolean formal=body.data().containsKey("formal") && body.flag("formal");
        var name=body.text("name",48);
        var labels=new HashMap<String,String>();
        var rules=new ArrayList<Rule>();
        for(var row:body.list("rules",50)) {
            var f=object(row).only("category","fromCents","toCents","requirements","confirmed");
            boolean confirmed=(formal || f.data().containsKey("confirmed")) && f.flag("confirmed");
            if(confirmed && !formal) throw invalid("试点档位不能标记为校方已确认");
            String category=f.text("category",32);
            long from=f.id("fromCents"),to=f.id("toCents");
            if(!CATEGORIES.contains(category) || to<from || to>MAX_CENTS) throw invalid("请核对报账分类和金额上下限");
            var seenCodes=new HashSet<String>();
            var seenLabels=new HashSet<String>();
            var items=new ArrayList<Requirement>();
            int minimum=0;
            for(var raw:f.list("requirements",8)) {
                var item=object(raw).only("code","label","min","max");
                var code=item.text("code",32);
                var label=item.text("label",24);
                if(!code.matches("[a-z][a-z0-9_]{1,31}")) throw invalid("材料编码须为 2 至 32 位小写字母、数字或下划线，且以字母开头");
                if(!seenCodes.add(code) || !seenLabels.add(label)) throw invalid("同档材料的编码和名称不能重复");
                if(!labels.computeIfAbsent(code,k->label).equals(label)) throw invalid("同一材料编码在各档的名称须一致");
                int min=quantity(item,"min",0),max=quantity(item,"max",Math.max(1,min));
                minimum+=min;
                items.add(new Requirement(code,label,min,max));
            }
            if(minimum<1 || minimum>8) throw invalid("每档必交材料合计应为 1 至 8 份");
            if(formal) {
                if(confirmed && items.stream().noneMatch(i->i.min>0 && !i.code.equals("voucher")))
                    throw invalid("正式确认的档位须有明确的必交材料，不能只要求通用凭证");
                var forms=items.stream().filter(i->APPLICATIONS.contains(i.code)).toList();
                if(forms.size()>1 || forms.stream().anyMatch(i->i.min!=1 || i.max!=1))
                    throw invalid("同档事前申请单请指定 A、B、C 中的一种，必交 1 份，或不要求申请单");
            }
            rules.add(new Rule(category,from,to,List.copyOf(items),confirmed));
        }
        rules.sort(Comparator.comparingInt((Rule r)->CATEGORIES.indexOf(r.category)).thenComparingLong(Rule::fromCents));
        for(var category:CATEGORIES) {
            long next=1;
            for(var rule:rules) if(category.equals(rule.category)) {
                if(rule.fromCents!=next) throw invalid("每类金额须从 0.01 元开始，连续且不重叠");
                next=rule.toCents+1;
            }
            if(next!=MAX_CENTS+1) throw invalid("五类报账均须覆盖全部金额，末档上限为 999999999.99 元");
        }
        return new MaterialRules(name,List.copyOf(rules));
    }

    Rule match(String category,long cents) {
        return rules.stream().filter(r->r.category.equals(category) && cents>=r.fromCents && cents<=r.toCents)
            .findFirst().orElseThrow(()->invalid("请核对报账分类及金额"));
    }

    String label(String code) {
        return rules.stream().flatMap(r->r.requirements.stream()).filter(i->i.code.equals(code))
            .map(Requirement::label).findFirst().orElseThrow(()->conflict("材料与历史规则版本不一致"));
    }
}
