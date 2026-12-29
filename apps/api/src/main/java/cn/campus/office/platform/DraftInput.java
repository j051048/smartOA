package cn.campus.office.platform;

import java.util.*;
import com.fasterxml.jackson.annotation.JsonInclude;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.reimbursement.MaterialPolicy.*;

/** An incomplete reimbursement is valid to save, never sufficient to post. */
record DraftInput(String requestId,long version,Form form,Long previousId,Long repairId,
                  List<Long> attachmentIds,List<String> materialCodes) {
    record Form(String category,String title,String description,long amountCents,
                Long ruleVersion,Budgets.Choice budget,
                @JsonInclude(JsonInclude.Include.NON_EMPTY) String resubmissionNote) {
        Map<String,Object> fields(Long previous,Long repair) {
            var fields=new LinkedHashMap<String,Object>();
            fields.put("category",category);
            fields.put("title",title);
            fields.put("description",description);
            fields.put("amountCents",amountCents);
            if(previous!=null) fields.put("previousId",previous);
            if(resubmissionNote!=null && !resubmissionNote.isEmpty()) fields.put("resubmissionNote",resubmissionNote);
            if(repair!=null) fields.put("repairId",repair);
            if(ruleVersion!=null) fields.put("ruleVersion",ruleVersion);
            if(budget!=null) {
                fields.put("budgetYear",budget.year());
                fields.put("budgetVersion",budget.version());
                fields.put("projectCode",budget.projectCode());
            }
            return fields;
        }
    }

    static DraftInput parse(Map<String,Object> body,boolean update) {
        var f=new Fields(body).only("category","title","description","amountCents","requestId","version",
            "attachmentIds","materialCodes","ruleVersion","previousId","repairId","budgetYear","budgetVersion","projectCode","resubmissionNote");
        if(!update && body.containsKey("version")) throw invalid("新草稿无需版本号");
        String category=f.text("category",32);
        if(!CATEGORIES.contains(category)) throw invalid("请选择报账类别");
        var amount=body.get("amountCents");
        if(!(amount instanceof Integer || amount instanceof Long) || ((Number)amount).longValue()<0 ||
            ((Number)amount).longValue()>MAX_CENTS) throw invalid("请核对报账金额，未填写时使用零元");
        if(!(body.get("title") instanceof String) || !(body.get("description") instanceof String))
            throw invalid("标题及事由应为文本，可留空");
        var form=new Form(category,f.text("title",100,false),f.text("description",1000,false),
            ((Number)amount).longValue(),body.containsKey("ruleVersion")?f.id("ruleVersion"):null,Budgets.Choice.parse(body),
            Resubmissions.note(body));
        if(!(body.get("attachmentIds") instanceof List<?> files) || files.size()>8 ||
            !(body.get("materialCodes") instanceof List<?> codes) || codes.size()!=files.size())
            throw invalid("材料最多 8 份，请逐一对应类型");
        var ids=files.stream().map(Fields::positive).toList();
        if(ids.size()!=new HashSet<>(ids).size()) throw invalid("请勿重复添加同一份附件");
        var labels=codes.stream().map(raw->{
            if(!(raw instanceof String code) || !(code.isEmpty() || code.matches("[a-z][a-z0-9_]{1,31}")))
                throw invalid("请核对材料类型");
            return code;
        }).toList();
        return new DraftInput(AnnouncementRules.requestId(f),update?f.id("version"):0,form,
            body.containsKey("previousId")?f.id("previousId"):null,
            body.containsKey("repairId")?f.id("repairId"):null,ids,labels);
    }
}
