package cn.campus.office.platform;

import java.math.*;
import java.time.*;
import java.util.*;
import static cn.campus.office.platform.FinanceReview.*;
import static cn.campus.office.platform.OfficeError.*;

/** Only editable facts are accepted. Evidence, confidence and page geometry come from the stored OCR. */
final class VoucherChanges {
    record Input(long version,String token,long attachmentId,String reason,List<Field> changes) {}
    record Field(String name,Integer index,String value) {}
    record Applied(Facts facts,List<Delta> changes) {}
    private static final Set<String> HEAD=Set.of("number","invoiceCode","date","buyer","seller","totalCents","netCents","taxCents");
    private static final Set<String> LINE=Set.of("name","quantity","unitPrice","amountCents","taxRate","taxCents",
        "addLine","deleteLine");
    private static final Set<String> INVOICE=Set.of("invoiceCode","buyer","seller","netCents","taxCents","taxRate");
    private static final Set<String> COMPUTED=Set.of("missing_number","missing_total","missing_tax","tax_sum_mismatch",
        "line_amount_mismatch","line_tax_mismatch","lines_total_mismatch","lines_tax_mismatch","price_precision",
        "missing_line_tax","missing_quantity","missing_line_amount","missing_rows","manual_lines");

    @SuppressWarnings("unchecked")
    static Input parse(Map<String,Object> raw,boolean save) {
        var f=new Fields(raw).only("baseVersion","sourceToken","attachmentId","reason","changes");
        Object v=raw.get("baseVersion");
        if(!(v instanceof Integer || v instanceof Long) || ((Number)v).longValue()<0) throw invalid("请核对修正版本");
        var changes=new ArrayList<Field>();
        var seen=new HashSet<String>();
        for(Object value:f.list("changes",500)) {
            if(!(value instanceof Map<?,?> m) || m.size()!=3) throw invalid("修正项格式不正确");
            var row=new Fields((Map<String,Object>)m).only("field","lineIndex","value");
            var name=row.text("field",24);
            if(m.get("lineIndex")!=null && !(m.get("lineIndex") instanceof Integer)) throw invalid("请核对明细序号");
            var index=(Integer)m.get("lineIndex");
            if(index!=null && (index<0 || index>=500) || !(index==null?HEAD:LINE).contains(name)
                || !seen.add(index+"/"+name)) throw invalid("请核对修正字段、行号和重复项");
            String text=m.get("value")==null?null:row.text("value",120);
            if(text!=null && text.matches("(?s).*[\\p{Cc}\\p{Cs}].*")) throw invalid("修正值含无效字符");
            changes.add(new Field(name,index,text));
        }
        return new Input(((Number)v).longValue(),f.text("sourceToken",64),f.id("attachmentId"),
            f.text("reason",500,save),List.copyOf(changes));
    }

    private static String normalize(Field field,boolean invoice) {
        String name=field.name,s=field.value;
        if(!invoice && INVOICE.contains(name)) throw invalid("签收单不能修改发票专用字段");
        if(s==null) {
            if(name.equals("name") || name.equals("addLine")) throw invalid("品名不能为空");
            return null;
        }
        if(name.endsWith("Cents")) {
            if(!s.matches("[0-9]{1,12}")) throw invalid("金额应以整数分提交，最多 12 位");
            return Long.valueOf(s).toString();
        }
        switch(name) {
            case "invoiceCode" -> {
                if(!s.matches("[0-9]{10}|[0-9]{12}")) throw invalid("发票代码须为 10 或 12 位数字");
            }
            case "number" -> {
                if(invoice && !s.matches("[0-9]{8}|[0-9]{20}")) throw invalid("发票号码须为 8 或 20 位数字");
                if(s.length()>64) throw invalid("单据编号长度超限");
            }
            case "date" -> {
                try {
                    if(!s.matches("[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}")) throw invalid("日期格式为 YYYY-MM-DD");
                    LocalDate.parse(s);
                } catch(DateTimeException bad) { throw invalid("日期无效"); }
            }
            case "quantity","unitPrice","taxRate" -> {
                String pattern=switch(name) {
                    case "quantity" -> "[0-9]{1,16}(\\.[0-9]{1,12})?";
                    case "unitPrice" -> "[0-9]{1,10}(\\.[0-9]{1,16})?";
                    default -> "[0-9]{1,10}(\\.[0-9]{1,8})?";
                };
                if(!s.matches(pattern))
                    throw invalid("数量、单价或税率精度不正确");
                var decimal=new BigDecimal(s);
                if(name.equals("quantity") && decimal.signum()<=0 || name.equals("taxRate") && decimal.compareTo(BigDecimal.valueOf(100))>0
                    || name.equals("unitPrice") && decimal.compareTo(new BigDecimal("9999999999.99"))>0)
                    throw invalid("请核对数量、单价或税率范围");
                return decimal.stripTrailingZeros().toPlainString();
            }
        }
        return s;
    }

    private static Long cents(String value) { return value==null?null:Long.valueOf(value); }
    private static Long rounded(BigDecimal value) { return value.setScale(0,RoundingMode.HALF_UP).longValueExact(); }
    private static String str(Long value) { return value==null?null:value.toString(); }
    private static String change(String old,Field field,boolean invoice,List<Delta> deltas) {
        String value=normalize(field,invoice);
        if(Objects.equals(old,value) || (Set.of("unitPrice","quantity","taxRate").contains(field.name)
            && old!=null && value!=null && new BigDecimal(old).compareTo(new BigDecimal(value))==0)) return old;
        deltas.add(new Delta(field.name,field.index,old,value));
        return value;
    }
    private static void remove(Line row,int index,List<Delta> changes) {
        changes.add(new Delta("deleteLine",index,row.name(),null));
        if(row.quantity()!=null) changes.add(new Delta("quantity",index,row.quantity(),null));
        if(row.unitPrice()!=null) changes.add(new Delta("unitPrice",index,row.unitPrice(),null));
        if(row.amountCents()!=null) changes.add(new Delta("amountCents",index,str(row.amountCents()),null));
        if(row.taxRate()!=null) changes.add(new Delta("taxRate",index,row.taxRate(),null));
        if(row.taxCents()!=null) changes.add(new Delta("taxCents",index,str(row.taxCents()),null));
    }
    private static String calculated(BigDecimal value) {
        BigDecimal fen=value.setScale(0,RoundingMode.HALF_UP);
        if(fen.signum()<0 || fen.precision()>12) throw invalid("明细计算金额超出范围，请核对数量、单价和税率");
        return fen.toPlainString();
    }
    // Explicit amounts, including an intentional clear, override derived values.
    // The printed document totals are always independent cross-checks.
    private static Line revise(Line row,int index,Map<String,Field> fields,boolean invoice,List<Delta> deltas) {
        boolean added=row==null;
        if(added) {
            if(!fields.containsKey("addLine") || fields.containsKey("name"))
                throw invalid("请从现有明细末尾依次补录并填写品名");
            row=Line.added(change(null,fields.get("addLine"),invoice,deltas));
        } else if(fields.containsKey("addLine")) throw invalid("不能覆盖已有明细");
        String name=row.name(),qty=row.quantity(),price=row.unitPrice(),rate=row.taxRate();
        Long unit=row.unitPriceCents(),amount=row.amountCents(),tax=row.taxCents();
        for(var edit:fields.values()) {
            switch(edit.name) {
                case "addLine" -> { /* recorded above */ }
                case "name" -> name=change(name,edit,invoice,deltas);
                case "quantity" -> qty=change(qty,edit,invoice,deltas);
                case "unitPrice" -> {
                    price=change(price,edit,invoice,deltas);
                    unit=price==null?null:rounded(new BigDecimal(price).movePointRight(2));
                }
                case "amountCents" -> amount=cents(change(str(amount),edit,invoice,deltas));
                case "taxRate" -> rate=change(rate,edit,invoice,deltas);
                case "taxCents" -> tax=cents(change(str(tax),edit,invoice,deltas));
                default -> throw invalid("不支持的明细字段");
            }
        }
        if(!fields.containsKey("amountCents") && qty!=null && price!=null &&
            (!Objects.equals(qty,row.quantity()) || !Objects.equals(price,row.unitPrice()))) {
            var fen=new BigDecimal(qty).multiply(new BigDecimal(price)).movePointRight(2);
            amount=cents(change(str(amount),new Field("amountCents",index,calculated(fen)),invoice,deltas));
        }
        if(added && amount==null) throw invalid("请补齐新增明细的数量和单价，或填写行金额");
        if(invoice && !fields.containsKey("taxCents") && amount!=null && rate!=null &&
            (!Objects.equals(rate,row.taxRate()) || !Objects.equals(amount,row.amountCents()))) {
            var fen=new BigDecimal(rate).multiply(BigDecimal.valueOf(amount,2));
            tax=cents(change(str(tax),new Field("taxCents",index,calculated(fen)),true,deltas));
        }
        return new Line(name,qty,unit,amount,row.page(),row.evidence(),row.confidence(),
            row.line(),row.box(),price,tax,rate);
    }

    static Applied apply(Facts f,List<Field> updates) {
        if(f==null || !Set.of("invoice","receipt").contains(f.kind())) throw conflict("仅已识别的发票或签收单可修正");
        boolean invoice=f.kind().equals("invoice");
        var deltas=new ArrayList<Delta>();
        var head=new HashMap<String,String>();
        head.put("number",f.number()); head.put("invoiceCode",f.invoiceCode()); head.put("date",f.date());
        head.put("buyer",f.buyer()); head.put("seller",f.seller()); head.put("totalCents",str(f.totalCents()));
        head.put("netCents",str(f.netCents())); head.put("taxCents",str(f.taxCents()));
        // Indices refer to the submitted base version. Do not shift identities while
        // applying deletions. Newly appended rows are indexed after the old last row.
        var changes=new TreeMap<Integer,Map<String,Field>>();
        for(var edit:updates) {
            if(edit.index==null) continue;
            if(edit.index<0 || edit.index>=500 || changes.computeIfAbsent(edit.index,k->new LinkedHashMap<>())
                    .putIfAbsent(edit.name,edit)!=null) throw invalid("请核对明细行号和重复项");
        }
        var lines=new ArrayList<Line>();
        int count=f.lines().size(),end=changes.isEmpty()?count:Math.max(count,changes.lastKey()+1);
        for(int i=0;i<end;i++) {
            Line row=i<count?f.lines().get(i):null;
            var fields=changes.get(i);
            if(fields==null) {
                if(row==null) throw invalid("请从现有明细末尾依次补录");
                lines.add(row);
            } else if(fields.containsKey("deleteLine")) {
                if(row==null || fields.size()!=1 || fields.get("deleteLine").value!=null)
                    throw invalid("只能删除已有明细，不能同时修正该行");
                remove(row,i,deltas);
            } else lines.add(revise(row,i,fields,invoice,deltas));
        }
        for(var edit:updates) if(edit.index==null) {
            if(!HEAD.contains(edit.name)) throw invalid("请核对票头字段");
            head.put(edit.name,change(head.get(edit.name),edit,invoice,deltas));
        }
        if(invoice && head.get("number")!=null && head.get("number").matches("[0-9]{20}") && head.get("invoiceCode")!=null) {
            if(updates.stream().anyMatch(edit->edit.name.equals("invoiceCode") && edit.value!=null))
                throw invalid("数电发票只需 20 位发票号码，请清空发票代码");
            if(!Objects.equals(f.number(),head.get("number")) || head.get("number").equals(head.get("invoiceCode")))
                head.put("invoiceCode",change(head.get("invoiceCode"),new Field("invoiceCode",null,null),true,deltas));
        }
        if(deltas.isEmpty()) throw invalid("字段内容没有变化");
        var effective=new Facts(f.kind(),head.get("number"),head.get("invoiceCode"),cents(head.get("totalCents")),
            List.copyOf(lines),f.evidence(),f.issues(),f.engine(),f.pages(),f.textDigest(),
            cents(head.get("netCents")),cents(head.get("taxCents")),head.get("date"),head.get("buyer"),head.get("seller"));
        if(!effective.validEdited()) throw invalid("修正后数据无效");
        return new Applied(recalculate(effective),List.copyOf(deltas));
    }

    // Follow the extraction module's decimal and half-up rounding. Never infer missing tax as zero.
    static Facts recalculate(Facts f) {
        var notes=new LinkedHashSet<Note>();
        for(var n:f.issues()) if(!COMPUTED.contains(n.code())) {
            // An unparsed table row can share the same page as a corrected one. Keep the OCR caveat.
            if(n.code().equals("incomplete_row") && !n.message().startsWith("原始识别"))
                notes.add(new Note(n.code(),"原始识别提示明细不完整，请对照原件确认有无漏项。",n.page()));
            else notes.add(n);
        }
        boolean invoice=f.kind().equals("invoice");
        Long total=f.totalCents(),net=f.netCents(),tax=f.taxCents();
        if(total==null) notes.add(new Note("missing_total","票据合计缺失，请人工核对。",null));
        if(invoice) {
            if(f.number()==null) notes.add(new Note("missing_number","发票号码缺失，无法按号码查重。",null));
            if(net==null || tax==null) notes.add(new Note("missing_tax","发票未税金额或税额缺失，不能按零处理。",null));
            else if(total!=null && net+tax!=total) notes.add(new Note("tax_sum_mismatch",
                "未税金额与税额之和为 "+yuan(net+tax)+" 元，与价税合计 "+yuan(total)+" 元不符。",null));
        }
        if(f.lines().isEmpty()) notes.add(new Note("missing_rows","尚无有效明细，请核对原件并补录。",null));
        if(f.lines().stream().anyMatch(Line::manual))
            notes.add(new Note("manual_lines","含人工补录明细，请对照原件核验品名和金额。",null));
        long amounts=0,taxes=0;
        boolean allAmounts=!f.lines().isEmpty(),allTaxes=allAmounts;
        int index=0;
        for(var line:f.lines()) {
            String item="第 "+(++index)+" 项「"+line.name()+"」";
            Long amount=line.amountCents();
            if(amount==null) {
                allAmounts=false;
                notes.add(new Note("missing_line_amount",item+"行金额缺失。",line.sourcePage()));
            } else amounts+=amount;
            if(line.quantity()==null || new BigDecimal(line.quantity()).signum()<=0)
                notes.add(new Note("missing_quantity",item+"数量缺失或无效。",line.sourcePage()));
            if(line.unitPrice()!=null) {
                var price=new BigDecimal(line.unitPrice());
                boolean matches=false;
                if(amount!=null && line.quantity()!=null) {
                    var computed=new BigDecimal(line.quantity()).multiply(price).setScale(2,RoundingMode.HALF_UP);
                    matches=computed.compareTo(BigDecimal.valueOf(amount,2))==0;
                    if(!matches) notes.add(new Note("line_amount_mismatch",item+"数量乘单价为 "+computed.toPlainString()
                        +" 元，与行金额 "+yuan(amount)+" 元不符。",line.sourcePage()));
                }
                // A VAT unit price can contain fractions of a cent. Keep the same rule as extraction.
                if(price.stripTrailingZeros().scale()>2 && (!invoice || !matches)) notes.add(new Note("price_precision",
                    item+"单价超过两位小数，按原始精度核算行金额。",line.sourcePage()));
            }
            if(line.taxCents()==null) {
                allTaxes=false;
                if(line.taxRate()!=null) notes.add(new Note("missing_line_tax",item+"有税率但缺少税额。",line.sourcePage()));
            } else {
                taxes+=line.taxCents();
                if(line.taxRate()!=null && amount!=null) {
                    long computed=rounded(new BigDecimal(line.taxRate()).multiply(BigDecimal.valueOf(amount)).movePointLeft(2));
                    if(computed!=line.taxCents()) notes.add(new Note("line_tax_mismatch",item+"按税率复算为 "
                        +yuan(computed)+" 元，与行税额 "+yuan(line.taxCents())+" 元不符。",line.sourcePage()));
                }
            }
        }
        Long expected=invoice?net:total;
        if(allAmounts && expected!=null && amounts!=expected)
            notes.add(new Note("lines_total_mismatch","明细合计 "+yuan(amounts)+" 元，与票面"
                +(invoice?"未税金额":"金额")+" "+yuan(expected)+" 元不符。",null));
        if(invoice && tax!=null && allTaxes && taxes!=tax)
            notes.add(new Note("lines_tax_mismatch","明细税额之和为 "+yuan(taxes)+" 元，与合计税额 "+yuan(tax)+" 元不符。",null));
        return new Facts(f.kind(),f.number(),f.invoiceCode(),total,f.lines(),f.evidence(),List.copyOf(notes),
            f.engine(),f.pages(),f.textDigest(),net,tax,f.date(),f.buyer(),f.seller());
    }
}
