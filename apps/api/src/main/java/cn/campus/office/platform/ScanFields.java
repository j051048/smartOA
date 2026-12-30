package cn.campus.office.platform;

import java.text.Normalizer;
import java.util.*;
import static cn.campus.office.platform.FinanceReview.*;
import static cn.campus.office.reimbursement.MaterialPolicy.MAX_CENTS;

/** Owner-only hints. No budget ID, approval field or financial decision is writable here. */
final class ScanFields {
    record Suggestion(String field,String value,Integer page,String text) {}
    private static final double MIN_SCORE=.85; // finance_fields.MIN_SCORE

    static List<Suggestion> from(MaterialPreviews.Task task) {
        if(!"ready".equals(task.state()) || task.raw()==null) return List.of();
        if(task.raw().contract()!=null) return contract(task.raw());
        var facts=task.facts();
        if(facts==null || !"invoice".equals(facts.kind()) || !Set.of("voucher","invoice").contains(task.code())
            || facts.issues().stream().anyMatch(n->Set.of("mixed_documents","kind_mismatch","abnormal_invoice",
                "multiple_invoices","duplicate_invoice_copy").contains(n.code())))
            return List.of();
        var original=task.raw().voucher();
        var result=new ArrayList<Suggestion>();
        Long amount=facts.totalCents();
        if(amount!=null && amount>0 && amount<=MAX_CENTS) {
            boolean corrected=!amount.equals(original.totalCents());
            var source=evidence(facts,"价税合计");
            if(corrected || source!=null && facts.issues().stream().noneMatch(n->n.code().equals("ambiguous_amount"))) {
                result.add(new Suggestion("amountCents",amount.toString(),corrected?null:source.page(),
                    corrected?"经办人已修正价税合计，请核对修正记录":source.text()));
            }
        }
        // The generated reason is deliberately limited to actual items on this invoice.
        // No inferred teaching purpose, guessed budget or contract amount.
        for(var line:facts.lines()) {
            String item=line.name().strip().replaceFirst("^\\*[^*]+\\*","").strip();
            // A deletion shifts list indices. Match the retained OCR location and quote.
            boolean edited=line.manual() || original.lines().stream().noneMatch(raw->
                raw.page()==line.page() && raw.line()==line.line() && raw.box().equals(line.box()) &&
                raw.evidence().equals(line.evidence()) && raw.name().equals(line.name()));
            if(item.isBlank() || item.length()>90 || !edited && line.confidence()<MIN_SCORE) continue;
            String subject=item+(facts.lines().size()>1?"等":"");
            Integer page=edited?null:line.page();
            String quote=line.manual()?"经办人已补录品名，请核对修正记录":edited?"经办人已修正品名，请核对修正记录":line.evidence();
            result.add(new Suggestion("title",subject+"费用报账",page,quote));
            result.add(new Suggestion("description","报销"+subject+"费用",page,quote));
            break;
        }
        if(result.stream().noneMatch(s->s.field().equals("description")) && facts.seller()!=null && !facts.seller().isBlank()) {
            var source=evidence(facts,"销售方");
            boolean edited=!facts.seller().equals(original.seller());
            if((source!=null || edited) && facts.seller().length()<=100) {
                String seller=facts.seller();
                Integer page=edited?null:source.page();
                String text=edited?"经办人已修正销售方，请核对修正记录":source.text();
                if(seller.length()<=90) result.add(new Suggestion("title",seller+"费用报账",page,text));
                result.add(new Suggestion("description","报销"+seller+"开具的发票费用",page,text));
            }
        }
        return List.copyOf(result);
    }

    private static Evidence evidence(Facts facts,String field) {
        return facts.evidence().stream().filter(e->field.equals(e.field()) && e.confidence()>=MIN_SCORE)
            .findFirst().orElse(null);
    }

    private static List<Suggestion> contract(PreflightEngine.Extraction raw) {
        if(raw.scan()==null || raw.scan().size()>3) return List.of();
        var seen=new HashSet<String>();
        for(var s:raw.scan()) {
            if(s==null || s.field()==null || !seen.add(s.field()) || s.page()==null || s.page()<1 || s.page()>raw.pages()
                || s.value()==null || s.value().isBlank() || s.value().length()>100 || s.text()==null || s.text().isBlank()
                || !Normalizer.normalize(s.text(),Normalizer.Form.NFKC).replaceAll("(?U)\\s+","").contains(s.value()))
                return List.of();
            boolean matches=switch(s.field()) {
                case "project" -> true;
                case "partyA" -> s.value().equals(raw.contract().partyA());
                case "partyB" -> s.value().equals(raw.contract().partyB());
                case "buyer","seller" -> raw.contract().partyA()==null && raw.contract().partyB()==null
                    && raw.joint()!=null && s.value().equals(s.field().equals("buyer")
                        ?raw.joint().fields().buyer():raw.joint().fields().seller());
                default -> false;
            };
            if(!matches) return List.of();
        }
        return raw.scan();
    }
}
