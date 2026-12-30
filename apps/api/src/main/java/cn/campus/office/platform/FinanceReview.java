package cn.campus.office.platform;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.*;
import cn.campus.office.platform.RiskPolicies.Basis;

/** No routing or approval decisions here. Money is always integer fen. */
final class FinanceReview {
    record Line(String name,String quantity,Long unitPriceCents,Long amountCents,int page,String evidence,double confidence,
                int line,List<Double> box,String unitPrice,Long taxCents,String taxRate) {
        private static final String MANUAL="人工补录（无原文定位）";
        static Line added(String name) {
            return new Line(name,null,null,null,0,MANUAL,0,0,List.of(),null,null,null);
        }
        boolean manual() {
            return page==0 && line==0 && confidence==0 && box!=null && box.isEmpty() && MANUAL.equals(evidence);
        }
        Integer sourcePage() { return manual()?null:page; }
    }
    record Evidence(String field,String value,int page,String text,double confidence,int line,List<Double> box) {}
    record Note(String code,String message,Integer page) {}
    record Facts(String kind,String number,String invoiceCode,Long totalCents,List<Line> lines,List<Evidence> evidence,
                 List<Note> issues,String engine,int pages,String textDigest,
                 Long netCents,Long taxCents,String date,String buyer,String seller) {
        private boolean validMoney(Long cents) { return cents==null || (cents>=0 && cents<=999_999_999_999L); }
        private boolean validOrigin(int page,double confidence,int line,List<Double> box) {
            return page>0 && page<=pages && confidence>=0 && confidence<=1 && line>0
                && box!=null && box.size()==4 && box.stream().allMatch(n->n!=null && n>=0 && n<=1)
                && box.get(0)<box.get(2) && box.get(1)<box.get(3);
        }
        // A worker response or OCR cache entry must always have real coordinates.
        boolean valid() { return valid(false); }
        boolean validEdited() { return valid(true); }
        private boolean valid(boolean edited) {
            return pages>=1 && pages<=6 && engine!=null && !engine.isBlank() && engine.length()<=160
                && kind!=null && Set.of("invoice","receipt","unknown").contains(kind)
                && (number==null || number.length()<=64) && (invoiceCode==null || invoiceCode.length()<=64)
                && (textDigest==null || textDigest.matches("[a-f0-9]{64}")) && validMoney(totalCents)
                && validMoney(netCents) && validMoney(taxCents)
                && lines!=null && lines.size()<=500 && lines.stream().allMatch(l->l!=null && l.name!=null
                    && (validOrigin(l.page,l.confidence,l.line,l.box) || edited && l.manual())
                    && validMoney(l.unitPriceCents) && validMoney(l.amountCents)
                    && validMoney(l.taxCents)
                    && l.evidence!=null && !l.evidence.isBlank())
                && evidence!=null && evidence.size()<=1000 && evidence.stream().allMatch(e->e!=null
                    && e.field!=null && e.value!=null && validOrigin(e.page,e.confidence,e.line,e.box)
                    && e.text!=null && !e.text.isBlank())
                && issues!=null && issues.stream().allMatch(i->i!=null && i.code!=null && i.message!=null
                    && (i.page==null || (i.page>=1 && i.page<=pages)));
        }
        String invoiceNumber() {
            return "invoice".equals(kind) && number!=null && number.matches("[0-9]{8}|[0-9]{20}") ? number : null;
        }
    }
    record Source(long id,String name,String declared,String state,String error,Instant updated,boolean cached,Facts facts,String digest) {
        Source(long id,String name,String declared,String state,String error,Instant updated,boolean cached,Facts facts) {
            this(id,name,declared,state,error,updated,cached,facts,null);
        }
    }
    // A digital invoice has one complete identifier. For older invoices an absent code
    // makes an equal eight-digit number a possible match that needs checking.
    static boolean sameInvoice(String number,String code,String other,String otherCode) {
        return number!=null && number.equals(other) && (number.length()==20 ||
            number.length()==8 && (code==null || otherCode==null || code.equals(otherCode)));
    }
    record DocumentReview(long id,String name,String declared,String state,String kind,String engine,int pages,
        boolean cached,String number,String invoiceCode,Long totalCents,List<Line> lines,List<Evidence> evidence,
        Long netCents,Long taxCents,String date,String buyer,String seller) {}
    record Delta(String field,Integer lineIndex,String before,String after) {}
    record Edit(long version,long attachmentId,String actor,String createdAt,String reason,List<Delta> changes) {}
    record Issue(String code,String level,String message,Long attachmentId,Integer page) {}
    record Result(String status,boolean requiresManualReview,long thresholdCents,String updatedAt,long claimAmountCents,
        Long invoiceTotalCents,Long receiptTotalCents,List<DocumentReview> documents,List<Issue> issues,
        long editVersion,String sourceToken,boolean canEdit,List<Edit> history,Basis thresholdBasis) {
        Result(String status,boolean requiresManualReview,long thresholdCents,String updatedAt,long claimAmountCents,
            Long invoiceTotalCents,Long receiptTotalCents,List<DocumentReview> documents,List<Issue> issues,
            long editVersion,String sourceToken,boolean canEdit,List<Edit> history) {
            this(status,requiresManualReview,thresholdCents,updatedAt,claimAmountCents,invoiceTotalCents,receiptTotalCents,
                documents,issues,editVersion,sourceToken,canEdit,history,Basis.unit_price);
        }
        Result(String status,boolean requiresManualReview,long thresholdCents,String updatedAt,long claimAmountCents,
            Long invoiceTotalCents,Long receiptTotalCents,List<DocumentReview> documents,List<Issue> issues) {
            this(status,requiresManualReview,thresholdCents,updatedAt,claimAmountCents,invoiceTotalCents,receiptTotalCents,
                documents,issues,0,"",false,List.of());
        }
    }

    private static final Set<String> WARN=Set.of("kind_mismatch","mixed_documents","multiple_invoices","duplicate_invoice_copy","tax_sum_mismatch",
        "line_amount_mismatch","line_tax_mismatch","lines_total_mismatch","lines_tax_mismatch","abnormal_invoice");
    static String failure(String code) {
        return switch(Objects.toString(code,"")) {
            case "no_text" -> "未识别到文字，请核对清晰度或原件。";
            case "document_too_large","document_page_limit" -> "文件超过识别上限（6 页或图像过大），请逐页人工核验。";
            case "source_changed" -> "凭证内容校验失败，请联系管理员。";
            case "invalid_evidence" -> "原文位置与识别结果不符，请对照原件核对。";
            case "document_invalid" -> "文件损坏、加密或格式不支持，请核对原件。";
            case "timeout" -> "本机识别超时，请重试或人工核对。";
            case "unavailable","document_unavailable" -> "本机识别组件不可用，请人工核对或稍后重试。";
            default -> "识别失败或结果不完整，请核对原件后重试。";
        };
    }
    private static class Totals {
        long sum;
        boolean found,incomplete;
        void add(Long value) {
            found=true;
            if(value==null) incomplete=true;
            else sum+=value;
        }
        Long value() { return found && !incomplete?sum:null; }
    }

    private static void compareQuantities(List<Line> invoices,List<Line> receipts,List<Issue> issues) {
        var billed=quantities(invoices);
        var accepted=quantities(receipts);
        if(billed.isEmpty() || accepted.isEmpty()) return;
        if(!billed.keySet().equals(accepted.keySet())) {
            issues.add(new Issue("item_names_differ","manual_review","发票与签收单的品名未完全匹配，请核对简称、规格和品项。",null,null));
        }
        for(String item:billed.keySet()) if(accepted.containsKey(item) && billed.get(item).compareTo(accepted.get(item))!=0) {
            issues.add(new Issue("quantity_mismatch","warning","发票与签收单的「"+item+"」数量不一致，请核对计量单位。",null,null));
        }
    }
    private static Map<String,BigDecimal> quantities(List<Line> lines) {
        var values=new TreeMap<String,BigDecimal>();
        for(var line:lines) {
            String key=line.name.replaceAll("[\\s　]","").replaceFirst("^\\*[^*]+\\*","");
            if(key.isBlank() || line.quantity==null || !line.quantity.matches("[0-9]{1,16}(\\.[0-9]{1,12})?")) return Map.of();
            values.merge(key,new BigDecimal(line.quantity),BigDecimal::add);
        }
        return values;
    }

    static Result evaluate(long amount,long limit,List<Source> sources,List<Issue> comparisons) {
        return evaluate(amount,limit,Basis.unit_price,sources,comparisons);
    }
    static Result evaluate(long amount,long limit,Basis basis,List<Source> sources,List<Issue> comparisons) {
        return evaluate(amount,limit,basis,sources,comparisons,Map.of());
    }
    static Result evaluate(long amount,long limit,Basis basis,List<Source> sources,List<Issue> comparisons,
                           Map<Long,PurchasePortions> portions) {
        var docs=new ArrayList<DocumentReview>();
        boolean allocated=false;
        var issues=new ArrayList<>(comparisons);
        var invoices=new Totals();
        var receipts=new Totals();
        var billed=new ArrayList<Line>();
        var accepted=new ArrayList<Line>();
        Instant latest=null;
        boolean running=false,started=false,uncertain=false;
        var checked=new ArrayList<Source>();
        for(var source:sources) {
            long id=source.id;
            if(source.updated!=null && (latest==null || source.updated.isAfter(latest))) latest=source.updated;
            running|=source.state.equals("running");
            started|=!source.state.equals("not_run");
            var f=source.facts;
            if(f==null) {
                docs.add(new DocumentReview(id,source.name,source.declared,source.state,"unknown",null,0,false,
                    null,null,null,List.of(),List.of(),null,null,null,null,null));
                if("failed".equals(source.state)) issues.add(new Issue("recognition_failed","manual_review",failure(source.error),id,null));
                if(!"skipped".equals(source.state)) uncertain=true;
                continue;
            }
            docs.add(new DocumentReview(id,source.name,source.declared,"ready",f.kind,f.engine,f.pages,source.cached,
                f.number,f.invoiceCode,f.totalCents,f.lines,f.evidence,f.netCents,f.taxCents,f.date,f.buyer,f.seller));
            // A historical match is a warning, not a second summand. Only overlap
            // within this set of originals makes its own subtotal indeterminate.
            boolean duplicate=false;
            for(var other:checked) {
                boolean copy=source.digest!=null && source.digest.equals(other.digest);
                if(!copy && !sameInvoice(f.invoiceNumber(),f.invoiceCode,other.facts.invoiceNumber(),other.facts.invoiceCode)) continue;
                duplicate=true;
                var code=copy?"duplicate_file":"duplicate_invoice";
                if(issues.stream().noneMatch(i->code.equals(i.code) && Objects.equals(i.attachmentId,id)))
                    issues.add(new Issue(code,"warning","与本单「"+other.name+"」"+(copy?"原件相同":"发票号码相同")+
                        "，请核对或移除重复项。",id,null));
                if("invoice".equals(other.facts.kind)) invoices.incomplete=true;
                if("receipt".equals(other.facts.kind)) receipts.incomplete=true;
                break;
            }
            checked.add(source);
            var portion=portions.get(id);
            Long effective=f.totalCents;
            if(portion!=null && !duplicate && portion.matches(f.kind,effective)) {
                effective=portion.share();
                allocated=true;
                issues.add(new Issue("purchase_allocation","manual_review",portion.explanation(),id,null));
            }
            if(f.kind.equals("invoice")) {
                boolean mixed=f.issues.stream().anyMatch(n->Set.of("multiple_invoices","duplicate_invoice_copy").contains(n.code));
                invoices.add(duplicate || mixed?null:effective);
                billed.addAll(f.lines);
            }
            else if(f.kind.equals("receipt")) { receipts.add(duplicate?null:effective); accepted.addAll(f.lines); }
            else uncertain=true;
            for(var note:f.issues) {
                if(basis==Basis.line_amount && note.code.equals("missing_line_amount")
                    && f.lines.stream().anyMatch(row->row.amountCents==null)) continue;
                issues.add(new Issue(note.code,WARN.contains(note.code)?"warning":"manual_review",note.message,id,note.page));
            }
            if(f.kind.equals("invoice") && f.number!=null && f.invoiceNumber()==null)
                issues.add(new Issue("invoice_number_format","manual_review","票号并非可自动比对的 8 位或 20 位数字，请核对原件和重复情况。",id,null));
            if(f.totalCents==null && f.issues.stream().noneMatch(i->i.code.equals("missing_total")))
                issues.add(new Issue("missing_total","manual_review","无法确定完整合计，请核对原件。",id,null));
            for(int i=0;i<f.lines.size();i++) {
                var line=f.lines.get(i);
                var measured=basis.read(line);
                if(measured!=null && measured>=limit)
                    issues.add(new Issue(basis.name()+"_at_or_above_limit","warning",
                        "第 "+(i+1)+" 项「"+line.name+"」"+basis.label+" "+yuan(measured)+" 元，达到或超过 "+yuan(limit)+" 元。",id,line.sourcePage()));
                else if(measured==null)
                    issues.add(new Issue("missing_"+basis.name(),"manual_review","第 "+(i+1)+" 项"+basis.label+"缺失，请核对原件。",id,line.sourcePage()));
            }
        }
        Long invoiceSum=uncertain?null:invoices.value(),receiptSum=uncertain?null:receipts.value();
        if(started && !running) {
            if(uncertain || invoices.incomplete || receipts.incomplete) {
                issues.add(new Issue("incomplete_totals","manual_review","有凭证未完整识别或疑似重复，相关合计暂不计算，请核对原件。",null,null));
            }
            if(invoiceSum!=null && invoiceSum!=amount)
                issues.add(new Issue("invoice_amount_mismatch","warning","发票合计 "+yuan(invoiceSum)+" 元与报账金额 "+yuan(amount)+" 元不一致。",null,null));
            if(receiptSum!=null && receiptSum!=amount)
                issues.add(new Issue("receipt_amount_mismatch","warning","签收单合计 "+yuan(receiptSum)+" 元与报账金额 "+yuan(amount)+" 元不一致。",null,null));
            if(invoiceSum!=null && receiptSum!=null) {
                if(!invoiceSum.equals(receiptSum))
                    issues.add(new Issue("document_amount_mismatch","warning","发票与签收单合计相差 "+yuan(Math.abs(invoiceSum-receiptSum))+" 元。",null,null));
                if(!allocated) compareQuantities(billed,accepted,issues);
                else issues.add(new Issue("purchase_quantities","manual_review","分次结算保留原件数量，请按采购批次核对本次明细。",null,null));
            }
            if(!uncertain && !invoices.found && !receipts.found)
                issues.add(new Issue("no_documents","manual_review","本单没有可识别的发票或签收材料，请人工核对。",null,null));
        }
        boolean warning=issues.stream().anyMatch(i->"warning".equals(i.level));
        String state=running?"running":!started?"not_run":warning?"warning":"manual_review";
        return new Result(state,true,limit,latest==null?null:latest.toString(),amount,invoiceSum,receiptSum,docs,issues,
            0,"",false,List.of(),basis);
    }
    static String yuan(long cents) { return BigDecimal.valueOf(cents,2).toPlainString(); }
}
