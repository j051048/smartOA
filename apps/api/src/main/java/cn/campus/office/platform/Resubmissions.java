package cn.campus.office.platform;

import java.util.*;
import static cn.campus.office.platform.OfficeError.invalid;

/** Never expose old upload identifiers. An old decision alone does not grant access to a later version. */
final class Resubmissions {
    private Resubmissions() {}

    record Summary(String title,String description,String category,long amountCents,int ruleVersion) {}
    record Change(String change,String before,String after) {}
    record Comparison(int revision,String reason,String note,Summary before,Summary after,List<Change> files) {}
    record Proof(String key,String code,String caption) {}
    record Version(int number,Summary summary,String note,List<Proof> proofs) {}

    static String note(Map<String,Object> body) {
        if(!body.containsKey("resubmissionNote")) return "";
        if(!body.containsKey("previousId")) throw invalid("仅退回补件时可填写补正说明");
        if(!(body.get("resubmissionNote") instanceof String)) throw invalid("补正说明应为文本");
        return new Fields(body).text("resubmissionNote",1000,false);
    }

    static Comparison compare(Version prior,Version next,String reason) {
        if(prior==null) return new Comparison(next.number,reason,next.note,null,next.summary,List.of());
        var rows=new ArrayList<Change>();
        var unmatched=new ArrayList<>(next.proofs);
        var removed=new ArrayList<Proof>();
        for(var p:prior.proofs) {
            var kept=unmatched.stream().filter(f->f.key.equals(p.key)).findFirst().orElse(null);
            if(kept==null) removed.add(p);
            else {
                rows.add(new Change(p.code.equals(kept.code)?"kept":"reclassified",p.caption,kept.caption));
                unmatched.remove(kept);
            }
        }
        // A single outgoing/incoming pair of the same material is a replacement.
        // Ambiguous many-to-many edits remain separate removals and additions.
        for(var p:removed) {
            var added=unmatched.stream().filter(f->f.code.equals(p.code)).toList();
            if(added.size()==1 && removed.stream().filter(f->f.code.equals(p.code)).count()==1) {
                rows.add(new Change("replaced",p.caption,added.getFirst().caption));
                unmatched.remove(added.getFirst());
            } else rows.add(new Change("removed",p.caption,null));
        }
        for(var f:unmatched) rows.add(new Change("added",null,f.caption));
        return new Comparison(next.number,reason,next.note,prior.summary,next.summary,List.copyOf(rows));
    }
}
