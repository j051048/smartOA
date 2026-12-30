package cn.campus.office.platform;

import java.math.BigDecimal;
import java.util.*;
import static cn.campus.office.platform.OfficeError.*;

final class ContractReview {
    static final List<String> CODES=List.of("imbalance","exemption","payment","acceptance","warranty","jurisdiction");
    record Evidence(int page,int line,String text,double confidence,List<Double> box) {
        boolean valid(int pages) {
            return page>=1 && page<=pages && line>=1 && text!=null && !text.isBlank()
                && text.codePointCount(0,text.length())<=2000 && confidence>=0 && confidence<=1
                && box!=null && box.size()==4 && box.stream().allMatch(n->n!=null && n>=0 && n<=1)
                && box.get(0)<box.get(2) && box.get(1)<box.get(3);
        }
    }
    record Finding(String code,String title,String level,String reason,String suggestion,List<Evidence> evidence) {
        boolean valid(int pages) {
            return title!=null && !title.isBlank() && Set.of("high","medium","low","manual").contains(level)
                && reason!=null && !reason.isBlank() && suggestion!=null && !suggestion.isBlank()
                && evidence!=null && evidence.size()<=120 && evidence.stream().allMatch(e->e.valid(pages))
                && (!evidence.isEmpty() || level.equals("low") || level.equals("manual"));
        }
    }
    record Analysis(String partyA,String partyB,String schoolRole,Long amountCents,List<String> notices,List<Finding> findings) {
        boolean valid(int pages) {
            return pages>0 && pages<=30 && Set.of("A","B","unknown").contains(schoolRole)
                && (amountCents==null || (amountCents>0 && amountCents<=999_999_999_999L))
                && notices!=null && notices.size()<=40 && findings!=null
                && CODES.equals(findings.stream().map(Finding::code).toList())
                && findings.stream().allMatch(f->f.valid(pages));
        }
        // Keep highlights on the submitter's own original, without the reviewer's analysis or recommendations.
        Analysis previewOnly() {
            return new Analysis(partyA,partyB,schoolRole,amountCents,List.of(),findings.stream()
                .map(f->new Finding(f.code,f.title,f.level,"经办人仅可查看本单的合同标注。","如有疑问，请联系部门负责人核对原件。",f.evidence)).toList());
        }
        Analysis forViewer(boolean summary,long claimed,boolean multiple) {
            if(summary) return new Analysis(null,null,"unknown",null,List.of("分管审批可查阅六项复核结论。"),
                findings.stream().map(f->new Finding(f.code,f.title,f.level,
                    switch(f.level) {
                        case "high" -> "有较高风险提示，请关注财务处理。";
                        case "medium" -> "有风险提示，请关注财务处理。";
                        case "manual" -> "需要人工核对。";
                        default -> "未发现明确命中，仍需人工核对。";
                    },"",List.of())).toList());
            var notes=new ArrayList<>(notices);
            if(multiple) notes.add("本单含多份合同，请结合各份金额和实际付款进度核对。");
            else if(amountCents!=null && amountCents!=claimed)
                notes.add("合同总金额与报账金额相差 "+BigDecimal.valueOf(Math.abs(amountCents-claimed),2)
                    +" 元，请核对分期付款、已付金额和本期应付金额。");
            return new Analysis(partyA,partyB,schoolRole,amountCents,notes,findings);
        }
    }
    record Decision(String code,String decision,String note) {}
    record Review(String reviewer,String reviewedAt,String summary,boolean manual,List<Decision> decisions) {}
    record Document(long id,String name,long taskId,int attempt,String state,String error,boolean cached,
        String engine,int pages,Analysis analysis,Review review) {}
    record Report(String status,boolean canReview,boolean complete,String scope,List<Document> documents) {}

    static Report report(ClaimAccess.Claim claim,List<Document> raw,String scope,boolean submitter,boolean finance) {
        boolean full=scope.equals("full"),summary=scope.equals("summary");
        long count=claim.attachments().stream().filter(a->a.code().equals("contract")).count();
        if(raw.size()!=count) throw conflict("合同清单有变化，请刷新报账详情");
        boolean complete=raw.stream().allMatch(d->d.review()!=null);
        var docs=raw.stream().map(d->new Document(d.id(),d.name(),d.taskId(),d.attempt(),d.state(),d.error(),d.cached(),
            summary?null:d.engine(),summary?0:d.pages(),
            d.analysis()==null?null:submitter?d.analysis().previewOnly():
                d.analysis().forViewer(summary,claim.amountCents(),count>1),
            full?d.review():null)).toList();
        String status=docs.stream().anyMatch(d->d.state().equals("running"))?"running":
            docs.stream().anyMatch(d->d.state().equals("failed"))?"failed":
            docs.isEmpty() || docs.stream().anyMatch(d->d.state().equals("not_run"))?"not_run":"ready";
        return new Report(status,full && finance && claim.canDecide() && claim.stage()==2,complete,scope,docs);
    }
    record Disposition(long taskId,int attempt,boolean manual,String summary,List<Decision> decisions) {
        @SuppressWarnings("unchecked")
        static Disposition parse(Map<String,Object> data) {
            var body=new Fields(data).only("taskId","attempt","manual","summary","decisions");
            long task=body.id("taskId");
            if(!(data.get("attempt") instanceof Integer attempt) || attempt<0) throw invalid("请刷新合同任务");
            String summary=body.text("summary",500);
            boolean manual=body.flag("manual");
            if(!(data.get("decisions") instanceof List<?> raw) || raw.size()!=(manual?0:CODES.size()))
                throw invalid("请完成所有风险类别的复核");
            var remaining=new HashSet<>(CODES);
            var items=new ArrayList<Decision>();
            for(Object value:raw) {
                if(!(value instanceof Map<?,?> map)) throw invalid("请核对复核项目");
                var f=new Fields((Map<String,Object>)map).only("code","decision","note");
                String code=f.text("code",32),decision=f.text("decision",16);
                if(!remaining.remove(code) || !Set.of("confirmed","corrected","dismissed").contains(decision))
                    throw invalid("风险类别重复或处理方式不正确");
                String note=f.text("note",300,false);
                if(note.isBlank() && !decision.equals("confirmed")) throw invalid("纠正或排除时须填写具体依据");
                items.add(new Decision(code,decision,note));
            }
            return new Disposition(task,attempt,manual,summary,List.copyOf(items));
        }
    }

    static String failure(String code) {
        return switch(Objects.toString(code,"")) {
            case "document_page_limit","document_too_large" -> "合同超过 30 页或识别容量，请下载原件逐页复核。";
            case "no_text" -> "未读到合同条款，请核对原件。";
            case "invalid_policy" -> "合同识别规则无效，请联系管理员并按原件人工复核。";
            case "invalid_evidence","source_changed" -> "原件或证据位置校验失败，不能显示标注，请人工核对。";
            case "timeout" -> "合同识别超时，可重试或查阅原件后人工复核。";
            default -> "合同无法识别，请检查原件或本机识别组件，支持重试和人工复核。";
        };
    }
}
