package cn.campus.office.platform;

import java.util.*;
import java.text.Normalizer;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class PurchaseFiles {
    private final OfficeStore store;
    private final MaterialPreviews previews;
    private final RiskPolicies risks;
    private final ObjectMapper mapper;
    PurchaseFiles(OfficeStore store,MaterialPreviews previews,RiskPolicies risks,ObjectMapper mapper) {
        this.store=store; this.previews=previews; this.risks=risks; this.mapper=mapper;
    }
    record File(long id,String name,int size) {}
    record Review(String state,List<String> lines,List<String> issues) {}
    record Inspection(Review review,boolean mismatch,Long contractAmount) {
        Inspection(Review review,boolean mismatch) { this(review,mismatch,null); }
        long limit(long approved) {
            return contractAmount==null?approved:Math.min(approved,contractAmount);
        }
        void confirm() {
            if(review.state.equals("running")) throw conflict("原件识别中，请稍后刷新再核对");
            if(mismatch) throw conflict("原件与登记信息不一致，请退回并更正");
        }
    }
    File file(long id) {
        return store.db.queryForObject("SELECT id,file_name,file_size FROM campus_upload WHERE school_id=1 AND id=?",
            (r,n)->new File(r.getLong(1),r.getString(2),r.getInt(3)),id);
    }
    record Source(long task,byte[] hash) {}
    Source bind(Account actor,long id,String code) {
        // Lock the upload before inspecting competing draft, food, repair and submission bindings.
        var hash=store.db.queryForList("""
            SELECT content_sha256 FROM campus_upload WHERE school_id=1 AND owner_id=? AND id=? FOR UPDATE
            """,byte[].class,actor.id(),id).stream().findFirst().orElseThrow(OfficeError::forbidden);
        SitePhotos.ensureNotFood(store,id);
        if(store.count("SELECT COUNT(*) FROM campus_purchase_event WHERE school_id=1 AND upload_id=?",id)>0 ||
            store.count("SELECT COUNT(*) FROM campus_claim_draft_file WHERE upload_id=?",id)>0 ||
            store.count("""
                SELECT COUNT(*) FROM campus_attachment a JOIN campus_upload u
                ON u.school_id=a.school_id AND u.object_key=a.object_key WHERE u.school_id=1 AND u.id=?
                """,id)>0) throw conflict("原件已关联其他业务，请选择本次新上传的文件");
        if(store.count("""
            SELECT COUNT(*) FROM campus_purchase p JOIN campus_upload u ON u.school_id=p.school_id AND u.id=p.contract_id
            WHERE p.school_id=1 AND p.state IN ('review','active','closed') AND u.content_sha256=?
            """,hash)>0 || store.count("SELECT COUNT(*) FROM campus_purchase_batch WHERE school_id=1 AND active_receipt=?",hash)>0
            || store.count("SELECT COUNT(*) FROM campus_purchase_paper WHERE school_id=1 AND active_hash=?",hash)>0)
            throw conflict("这份原件已用于采购合同、签收或发票登记");
        var task=previews.start(actor,id,code,previews.current(),null);
        return new Source(task.id(),hash);
    }
    static String normalized(String s) {
        return Normalizer.normalize(s,Normalizer.Form.NFKC).replaceAll("[\\s\\p{Z}]","").toUpperCase(Locale.ROOT);
    }
    static boolean different(String actual,String expected) {
        return actual!=null && !actual.isBlank() && !normalized(actual).equals(normalized(expected));
    }
    Inspection inspect(long task,String supplier,long cents,String number,boolean visible) {
        return inspect(task,supplier,cents,number,visible,number==null?"contract":"invoice");
    }
    Inspection receipt(long task,String supplier,long cents) {
        return inspect(task,supplier,cents,null,true,"receipt");
    }
    Inspection bill(long task,String supplier,long cents,String number,boolean red,boolean visible) {
        return inspect(task,supplier,cents,number,visible,"invoice",red);
    }
    private Inspection inspect(long task,String supplier,long cents,String number,boolean visible,String code) {
        return inspect(task,supplier,cents,number,visible,code,false);
    }
    static void checkDirection(FinanceReview.Facts v,long cents,boolean red,List<String> notes) {
        boolean marked=v.issues().stream().anyMatch(i->"credit_invoice".equals(i.code()));
        boolean abnormal=v.issues().stream().anyMatch(i->"abnormal_invoice".equals(i.code()));
        if(v.issues().stream().anyMatch(i->"void_invoice".equals(i.code()))) notes.add("票面含作废标记，请退回。");
        for(var e:v.evidence()) if("红字金额".equals(e.field())) {
            marked=true;
            try {
                var value=Normalizer.normalize(e.value(),Normalizer.Form.NFKC).replace(",","").strip();
                if(new java.math.BigDecimal(value).movePointRight(2).longValueExact()!=cents)
                    notes.add("红票价税合计与本次冲销金额不符。");
            } catch(ArithmeticException | NumberFormatException bad) { notes.add("红字金额格式异常，请核实原票。"); }
        }
        if(!red && (abnormal || marked)) notes.add("原件含红字或作废标记，不能作为蓝票登记。");
        if(red && !marked && (abnormal || v.totalCents()!=null))
            notes.add("未核实红字标记或负数合计，请勿用正数蓝票冲销。");
    }
    private Inspection inspect(long task,String supplier,long cents,String number,boolean visible,String code,boolean red) {
        boolean contract=code.equals("contract");
        return store.db.queryForObject("""
            SELECT state,error_code,result_json,risk_version FROM campus_material_preview WHERE school_id=1 AND id=?
            """,(r,n)->{
            String state=r.getString(1);
            if(state.equals("queued")) state="running";
            if(!visible || state.equals("running")) return new Inspection(new Review(state,List.of(),List.of()),false);
            var notes=new ArrayList<String>();
            if(state.equals("failed")) {
                notes.add(contract?ContractReview.failure(r.getString(2)):FinanceReview.failure(r.getString(2)));
                notes.add("请下载原件，逐项人工核实并在意见中说明。");
                return new Inspection(new Review(state,List.of(),notes),false);
            }
            var doc=mapper.readValue(r.getString(3),PreflightEngine.Extraction.class);
            var result=AgentResult.document(code,doc,risks.version(r.getInt(4)),red);
            boolean mismatch=false;
            if(contract) {
                var c=doc.contract();
                if(c==null) throw conflict("合同原件解析异常");
                var party="B".equals(c.schoolRole())?c.partyA():c.partyB();
                if(different(party,supplier)) notes.add("合同相对方与登记供应商不一致，请退回核实。");
                if(c.amountCents()!=null && c.amountCents()>cents) notes.add("合同总额超过已批准额度，请退回核实。");
                mismatch=!notes.isEmpty();
                if(c.amountCents()!=null && c.amountCents()<cents) notes.add("合同低于申请额，请按实际金额验收并结清余款。");
            } else if(code.equals("receipt")) {
                var v=doc.voucher();
                if("invoice".equals(v.kind())) notes.add("签收凭证识别为发票，请退回更换。");
                if(v.totalCents()!=null && v.totalCents()!=cents) notes.add("签收金额与本次到货登记金额不一致。");
                if(different(v.seller(),supplier)) notes.add("签收单供货方与采购供应商不一致。");
                mismatch=!notes.isEmpty();
                if(v.totalCents()==null || v.seller()==null) notes.add("部分字段未识别，请对照签收原件人工核实。");
            } else {
                var v=doc.voucher();
                if(v!=null) {
                    checkDirection(v,cents,red,notes);
                    if(different(v.number(),number)) notes.add("发票号码与登记不一致。");
                    if(v.totalCents()!=null && v.totalCents()!=cents) notes.add("发票合计与所选批次总额不一致。");
                    if(different(v.seller(),supplier)) notes.add("销售方与采购供应商不一致。");
                    if("receipt".equals(v.kind())) notes.add("原件为签收单，请更换发票。");
                    mismatch=!notes.isEmpty();
                    boolean signed=red && v.evidence().stream().anyMatch(e->"红字金额".equals(e.field()));
                    if(v.number()==null || (v.totalCents()==null && !signed) || v.seller()==null)
                        notes.add("部分字段未识别，请对照发票原件人工核实。");
                }
            }
            if(!result.error().isEmpty()) notes.add(result.error());
            return new Inspection(new Review(state,result.lines(),notes),mismatch,contract?doc.contract().amountCents():null);
        },task);
    }
    void noPriorClaim(byte[] hash,String invoice) {
        if(store.count("""
            SELECT COUNT(*) FROM campus_attachment a JOIN campus_claim_revision c
             ON c.school_id=a.school_id AND c.id=a.revision_id
            LEFT JOIN campus_finance_review r ON r.school_id=a.school_id AND r.attachment_id=a.id
            WHERE a.school_id=1 AND c.state IN ('in_review','approved')
              AND (a.content_sha256=? OR r.invoice_number=?)
            """,hash,invoice)>0) throw conflict("这份凭证或票号已用于在审或已归档报账");
    }
}
