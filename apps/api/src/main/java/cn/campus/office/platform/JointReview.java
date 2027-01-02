package cn.campus.office.platform;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;

/** Immutable wire format for one revision. Money is in integer fen. */
final class JointReview {
    static final List<String> KINDS=List.of("invoice","receipt","contract","approval","minutes","unknown");
    record Evidence(String field,int page,int line,List<Double> box,String text,double confidence) {}
    record Fields(String kind,Long amountCents,boolean limit,String date,String buyer,String seller,
                  List<Evidence> evidence,List<String> notices) {}
    record Source(String engine,int pages,String digest,Fields fields) {}
    record Document(long id,String name,String code,String label,String state,String kind,int pages,
                    Long amountCents,boolean limit,String date,String buyer,String seller,List<Evidence> evidence,
                    List<String> notices,List<String> corrected,boolean contractReviewed,Long duplicateOf) {}
    record Count(String code,String label,int min,int max,int submitted,int verified) {}
    record Finding(String group,String code,String level,String message,List<Long> attachments,String field) {}
    record Check(List<Count> requirements,List<Finding> findings) {}
    record Note(long id,String actor,String createdAt,String note,String token) {}
    record Result(String status,long claimAmountCents,int ruleVersion,String policyName,long editVersion,
                  String token,boolean canConfirm,boolean confirmed,List<Note> history,
                  List<Document> documents,List<Count> requirements,List<Finding> findings,
                  @JsonInclude(JsonInclude.Include.NON_NULL) Integer differentEngineCount) {
        // Only the live projection reports incompatible sources. Do not change the archived JSON
        // or the documents included in existing confirmation tokens.
        Result(String status,long claimAmountCents,int ruleVersion,String policyName,long editVersion,
               String token,boolean canConfirm,boolean confirmed,List<Note> history,
               List<Document> documents,List<Count> requirements,List<Finding> findings) {
            this(status,claimAmountCents,ruleVersion,policyName,editVersion,token,canConfirm,confirmed,
                history,documents,requirements,findings,null);
        }
    }
}
