package cn.campus.office.platform;

import java.text.Normalizer;
import java.time.*;
import java.util.*;
import java.util.function.Function;
import java.util.stream.Stream;
import static cn.campus.office.platform.JointReview.*;
import static cn.campus.office.platform.FinanceReview.yuan;
import cn.campus.office.platform.MaterialRules.Requirement;

/** One input revision, no queries or clock. Keep the order stable across reads for evidence-bound feedback. */
final class JointChecks {
    private static final Map<String,String> LABELS=Map.of("invoice","发票","receipt","签收单",
        "contract","合同","approval","采购审批单","minutes","会议纪要");
    private final List<Finding> findings=new ArrayList<>();
    private final List<Document> documents;
    private final List<Document> known;

    private JointChecks(List<Document> documents) {
        this.documents=documents;
        known=documents.stream().filter(d->d.duplicateOf()==null && recognized(d)).toList();
    }
    static Check evaluate(String category,long claimCents,String createdAt,List<Requirement> requirements,
                          List<Document> documents) {
        return evaluate(category,claimCents,createdAt,requirements,documents,Map.of());
    }
    static Check evaluate(String category,long claimCents,String createdAt,List<Requirement> requirements,
                          List<Document> documents,Map<Long,PurchasePortions> portions) {
        var review=new JointChecks(documents);
        var counts=review.coverage(category,requirements);
        review.amounts(claimCents,portions);
        review.dates(Instant.parse(createdAt).atZone(ZoneId.of("Asia/Shanghai")).toLocalDate());
        review.party("buyer","采购方",Document::buyer);
        review.party("seller","供应方",Document::seller);
        return new Check(counts,List.copyOf(review.findings));
    }
    private void add(String group,String code,String severity,String text,List<Document> docs,String field) {
        findings.add(new Finding(group,code,severity,text,docs.stream().map(Document::id).distinct().toList(),field));
    }
    private static boolean recognized(Document d) {
        return "ready".equals(d.state()) && d.kind()!=null && LABELS.containsKey(d.kind());
    }
    private static String expected(String code) {
        return switch(code) {
            case "acceptance" -> "receipt";
            case "application_a","application_b","application_c","purchase_approval" -> "approval";
            default -> code;
        };
    }
    private static boolean supports(String code) {
        return "voucher".equals(code) || LABELS.containsKey(expected(code));
    }
    private static boolean matches(Document d) {
        return recognized(d) && ("voucher".equals(d.code()) || expected(d.code()).equals(d.kind()));
    }
    private List<Document> ofKind(String kind) {
        return known.stream().filter(d->kind.equals(d.kind())).toList();
    }

    // Port Nexus K fsc/evidence.evaluate (missing vs unverified) and Nexus Command
    // form_schema_service.validate_form_data (required and file counts) to the pinned school rules.
    private List<Count> coverage(String category,List<Requirement> requirements) {
        var counts=new ArrayList<Count>();
        var required=new HashSet<String>();
        for(var r:requirements) {
            var supplied=documents.stream().filter(d->d.code().equals(r.code())).toList();
            int verified=(int)supplied.stream().filter(d->d.duplicateOf()==null && matches(d)).count();
            counts.add(new Count(r.code(),r.label(),r.min(),r.max(),supplied.size(),verified));
            if(r.min()>0) required.add(expected(r.code()));
            if(supplied.size()<r.min() || supplied.size()>r.max()) {
                add("completeness","joint_missing","high","「"+r.label()+"」应交 "+r.min()+" 至 "+r.max()+
                    " 份，实际提交 "+supplied.size()+" 份。",supplied,"kind");
            }
            if(!supports(r.code())) {
                if(!supplied.isEmpty()) add("completeness","joint_incomplete","manual",
                    "「"+r.label()+"」仅核对上传份数，内容需人工查验。",supplied,"kind");
            } else if(verified<r.min() && supplied.size()>=r.min()) {
                long unresolved=supplied.stream().filter(d->d.duplicateOf()==null && !recognized(d)).count();
                boolean missing=verified+unresolved<r.min();
                add("completeness",missing?"joint_missing":"joint_incomplete",missing?"high":"manual",
                    "「"+r.label()+"」至少需 "+r.min()+" 份，已核验 "+verified+" 份。"+
                        (missing?"请补齐有效材料。":"请核对未确认的原件。"),supplied,"kind");
            }
        }
        for(var d:documents) {
            if(d.duplicateOf()!=null) {
                findings.add(new Finding("completeness","joint_duplicate","high","与另一份材料的原件或发票号码重复，份数与金额仅计一次，请核对原件。",
                    List.of(d.id(),d.duplicateOf()),"kind"));
            } else if(!recognized(d)) {
                if(supports(d.code())) add("completeness","joint_incomplete","manual",
                    "「"+d.label()+"」未取得可核验的材料类型，无法完整比对金额、日期及主体。",List.of(d),"kind");
            } else if(supports(d.code()) && !matches(d)) {
                add("completeness","joint_kind","high","申报为「"+d.label()+"」，原件识别为"+LABELS.get(d.kind())+
                    "，请核对是否错传。",List.of(d),"kind");
            }
        }
        var uncertain=known.stream().filter(d->!d.notices().isEmpty()).toList();
        if(!uncertain.isEmpty()) add("completeness","joint_incomplete","manual",
            "部分材料存在识别疑点，请按各份材料的提示核对原文。",uncertain,null);
        var contracts=ofKind("contract").stream().filter(d->!d.contractReviewed()).toList();
        if(!contracts.isEmpty()) add("completeness","joint_contract","manual",
            "合同尚无财务复核记录，请核对材料分类及合同风险。",contracts,"kind");
        if("procurement".equals(category) && requirements.stream().anyMatch(r->r.code().equals("voucher"))) {
            var optional=KINDS.stream().filter(LABELS::containsKey).filter(k->!required.contains(k) && ofKind(k).isEmpty())
                .map(LABELS::get).toList();
            if(!optional.isEmpty()) add("completeness","joint_incomplete","manual",
                "通用清单未单列为必交且未核验到"+String.join("、",optional)+"，请确认本次采购是否适用。",List.of(),null);
        }
        return List.copyOf(counts);
    }

    private record Amount(String label,long cents,List<Document> sources) {
        String show() { return label+" "+yuan(cents)+" 元"; }
    }
    // Adapted from Nexus K intelligence/checks.reconcile_checks. Compare complete
    // same-kind totals independently. Never add up a contract, a cap and its invoices.
    private void amounts(long claim,Map<Long,PurchasePortions> portions) {
        var absent=known.stream().filter(d->d.amountCents()==null).toList();
        if(!absent.isEmpty()) add("amount","joint_incomplete","manual",
            "部分材料缺少明确金额，未将空值按零处理，请核对原文及金额口径。",absent,"amountCents");
        var actual=new Amount("报账金额",claim,List.of());
        var amounts=new ArrayList<Amount>();
        amounts.add(actual);
        var limits=new ArrayList<Amount>();
        for(String kind:List.of("invoice","receipt","contract","approval","minutes")) {
            var group=ofKind(kind);
            if(group.isEmpty()) continue;
            String label=LABELS.get(kind);
            boolean bill=kind.equals("invoice") || kind.equals("receipt");
            if(!bill && group.size()>1) {
                add("amount","joint_incomplete","manual","存在多份"+label+
                    "，请核对分项、变更和付款范围，未自动累加或选用单份金额。",group,"amountCents");
                continue;
            }
            if(group.stream().anyMatch(d->d.amountCents()==null)) continue;
            if(bill && documents.stream().anyMatch(d->d.duplicateOf()==null && !recognized(d)
                && (expected(d.code()).equals(kind) || d.code().equals("voucher")))) continue;
            boolean limit=group.getFirst().limit();
            var amount=new Amount(label+(limit?"上限":bill?"合计":"金额"),
                group.stream().mapToLong(d->{
                    var portion=portions.get(d.id());
                    if(portion==null || !portion.matches(kind,d.amountCents())) return d.amountCents();
                    add("amount","joint_allocation","manual",portion.explanation(),List.of(d),"amountCents");
                    return portion.share();
                }).sum(),group);
            if(limit) { limits.add(amount); continue; }
            amounts.add(amount);
            if(amount.cents!=claim) {
                boolean partial=kind.equals("contract") && amount.cents>claim;
                add("amount","joint_amount",partial?"manual":bill || amount.cents<claim?"high":"medium",
                    amount.show()+"，与"+actual.show()+"相差 "+yuan(Math.abs(claim-amount.cents))+
                    " 元。"+(partial?"请核对是否分期付款。":""),group,"amountCents");
            }
        }
        for(var cap:limits) {
            var above=amounts.stream().filter(a->a.cents>cap.cents).toList();
            if(above.isEmpty()) continue;
            var sources=Stream.concat(cap.sources.stream(),above.stream().flatMap(a->a.sources.stream())).toList();
            add("amount","joint_limit","high",String.join("、",above.stream().map(Amount::show).toList())+
                "，超过"+cap.show()+"。请核对授权范围。",sources,"amountCents");
        }
    }

    private void dates(LocalDate submitted) {
        var valid=new LinkedHashMap<Document,LocalDate>();
        var missing=new ArrayList<Document>();
        for(var d:known) {
            try {
                if(d.date()==null) missing.add(d);
                else valid.put(d,LocalDate.parse(d.date()));
            } catch(DateTimeException invalid) { missing.add(d); }
        }
        if(!missing.isEmpty()) add("date","joint_incomplete","manual",
            "部分材料未取得有效日期，请核对原件及业务先后顺序。",missing,"date");
        valid.forEach((d,date)->{
            if(date.isAfter(submitted)) add("date","joint_date","high",LABELS.get(d.kind())+"日期 "+date+
                " 晚于报账提交日 "+submitted+"（北京时间）。",List.of(d),"date");
        });
        // No fixed order between meeting and approval, or between delivery and invoice.
        for(String earlier:List.of("approval","minutes","contract")) {
            var left=ofKind(earlier);
            var before=left.stream().filter(valid::containsKey).max(Comparator.comparing(valid::get));
            if(before.isEmpty()) continue;
            for(String later:List.of("contract","invoice","receipt")) {
                if(earlier.equals(later)) continue;
                var right=ofKind(later);
                var after=right.stream().filter(valid::containsKey).min(Comparator.comparing(valid::get));
                if(after.isEmpty()) continue;
                var a=before.get();
                var b=after.get();
                if(valid.get(a).isAfter(valid.get(b))) {
                    boolean multi=left.size()>1 || right.size()>1;
                    add("date","joint_date",multi?"manual":"medium",LABELS.get(earlier)+"日期 "+a.date()+
                        " 晚于"+LABELS.get(later)+"日期 "+b.date()+"。"+(multi?"请逐份核对业务对应关系。":"请核对办理顺序。"),
                        List.of(a,b),"date");
                }
            }
        }
    }

    // Nexus K intelligence/checks.normalized. Keep legal-name suffixes, punctuation and branch names.
    static String normalize(String value) {
        return value==null?"":Normalizer.normalize(value,Normalizer.Form.NFKC)
            .replaceAll("(?U)\\s+","").toLowerCase(Locale.ROOT);
    }
    private void party(String field,String role,Function<Document,String> value) {
        var parties=new LinkedHashMap<String,List<Document>>();
        for(var d:known) parties.computeIfAbsent(normalize(value.apply(d)),k->new ArrayList<>()).add(d);
        var missing=parties.remove("");
        if(missing!=null) add("party","joint_incomplete","manual",
            "部分材料未明确"+role+"，请核对主体名称与交易角色。",missing,field);
        if(parties.size()>1) {
            var sources=parties.values().stream().flatMap(List::stream).toList();
            var names=parties.values().stream().map(group->"「"+value.apply(group.getFirst())+"」").toList();
            add("party","joint_party","high",role+"名称存在差异，分别为"+String.join("、",names)+
                "。请核对是否涉及多个交易主体。",sources,field);
        } else if(known.size()==1 && missing==null) {
            add("party","joint_incomplete","manual","仅一份材料可核对"+role+"，请人工确认。",known,field);
        }
    }
}
