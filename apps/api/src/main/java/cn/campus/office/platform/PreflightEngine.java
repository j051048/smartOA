package cn.campus.office.platform;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** Draft and submitted work share the same evidence checks. No decisions or edits enter the cache. */
@Service @Profile("local")
class PreflightEngine {
    private final FinanceWorker finance;
    private final ContractWorker contracts;
    private final JointWorker joint;

    PreflightEngine(FinanceWorker finance,ContractWorker contracts,JointWorker joint) {
        this.finance=finance; this.contracts=contracts; this.joint=joint;
    }

    record Extraction(FinanceReview.Facts voucher,ContractReview.Analysis contract,int pages,String engine,
                      JointReview.Source joint,List<ScanFields.Suggestion> scan) {
        Extraction(FinanceReview.Facts voucher,ContractReview.Analysis contract,int pages,String engine,JointReview.Source joint) {
            this(voucher,contract,pages,engine,joint,List.of());
        }
        boolean valid(String declared,byte[] hash) {
            if(hash==null || hash.length!=32 || engine==null || engine.isBlank()) return false;
            if(joint!=null && (pages!=joint.pages() || !JointWorker.valid(joint,hash))) return false;
            if("contract".equals(declared))
                return voucher==null && contract!=null && engine.length()<=180 && contract.valid(pages);
            return Set.of("invoice","receipt","voucher").contains(declared) && contract==null && voucher!=null
                && voucher.valid() && pages==voucher.pages() && engine.equals(voucher.engine());
        }
    }

    // Bind to the three existing source fingerprints. Their persisted versions remain compatible.
    static String version() {
        var keys=List.of("preflight-v1",FinanceWorker.VERSION,ContractWorker.VERSION,JointWorker.VERSION);
        if(keys.contains("unavailable")) return "unavailable";
        return HexFormat.of().formatHex(OfficeStore.digest(String.join("/",keys).getBytes(StandardCharsets.UTF_8)));
    }

    static final class Failure extends IOException {
        final String code;
        Failure(String code) {
            this.code=code!=null && code.matches("[a-z_]{1,48}")?code:"recognition_failed";
        }
    }

    static JsonNode run(ObjectMapper mapper,LocalDocumentProcess.Mode mode,String argument,byte[] body)
        throws IOException,InterruptedException {
        var response=LocalDocumentProcess.run(mode,argument,body);
        if(response.error()!=null) throw new Failure(response.error());
        var json=mapper.readTree(response.bytes());
        if(json==null || !json.isObject()) throw new Failure("invalid_evidence");
        if(json.has("error")) throw new Failure(json.path("error").asString(""));
        return json;
    }

    Extraction extract(String code,byte[] payload,byte[] hash,RiskPolicies.Policy policy)
        throws IOException,InterruptedException {
        if(payload==null || !Arrays.equals(OfficeStore.digest(payload),hash)) throw new Failure("source_changed");
        if("unavailable".equals(version())) throw new Failure("unavailable");
        if("contract".equals(code)) return contracts.extract(payload,hash,policy);
        if(!Set.of("invoice","receipt","voucher").contains(code)) throw new Failure("document_invalid");
        Extraction result;
        try {
            result=finance.extract(code,payload,hash);
        } catch(Failure error) {
            // Unclassified contracts can exceed the six-page voucher limit.
            if(!"voucher".equals(code) || !"document_page_limit".equals(error.code)) throw error;
            var extended=contracts.extract(payload,hash,policy);
            if(extended.joint()!=null && "contract".equals(extended.joint().fields().kind())) return extended;
            throw error;
        }
        if("voucher".equals(code) && result.joint()!=null && "contract".equals(result.joint().fields().kind()))
            return contracts.extract(payload,hash,policy);
        return result;
    }

    // The caller checks owner, source, engine and rule snapshots inside the claim transaction.
    // Touch only fresh queue entries. A failed match leaves the regular OCR path in place.
    @Transactional(propagation=Propagation.MANDATORY)
    boolean promote(long revision,long attachment,byte[] hash,String declared,Extraction result) {
        if(result==null || "unavailable".equals(version()) || !result.valid(declared,hash)) return false;
        boolean copied="contract".equals(declared)
            ? contracts.promote(revision,attachment,hash,result)
            : finance.promote(revision,attachment,hash,declared,result.voucher());
        if(copied) joint.share(result.joint(),attachment,hash);
        return copied;
    }
}
