package cn.campus.office.platform;

import java.nio.ByteBuffer;
import java.text.Normalizer;
import java.util.*;
import java.util.regex.Pattern;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import static cn.campus.office.platform.OfficeError.*;

@Service
@Profile("local")
public class RiskPolicies {
    private final OfficeStore store;
    private final ObjectMapper mapper;
    RiskPolicies(OfficeStore store,ObjectMapper mapper) {
        this.store=store; this.mapper=mapper;
    }

    record Check(String code,boolean enabled,List<String> keywords,String level) {}
    record Contract(int paymentDays,int warrantyMonths,List<Check> checks) {}
    public enum Basis {
        unit_price("单价"), line_amount("行合计");
        public final String label;
        Basis(String label) { this.label=label; }
        Long read(FinanceReview.Line row) {
            return this==line_amount ? row.amountCents() : row.unitPriceCents();
        }
    }
    public record Policy(int version,String reason,long thresholdCents,int paymentDays,int warrantyMonths,
                  List<Check> checks,String publishedBy,String publishedAt,Basis thresholdBasis) {
        Contract contract() { return new Contract(paymentDays,warrantyMonths,checks); }
    }
    record Change(long thresholdCents,String reason,Contract contract,Basis thresholdBasis) {}
    private static final Pattern SPACE=Pattern.compile("(?U)\\s+");
    private static final Pattern UNSAFE=Pattern.compile("[\\p{Cc}\\p{Cs}]");
    private static List<String> keywords(Object value) {
        if(!(value instanceof List<?> raw) || raw.size()>20) throw invalid("每项最多可填 20 个补充关键词");
        var result=new ArrayList<String>();
        var seen=new HashSet<String>();
        for(Object item:raw) {
            if(!(item instanceof String word) || UNSAFE.matcher(word).find()) throw invalid("关键词含有无效字符");
            word=word.replaceAll("(?U)^\\s+|\\s+$","");
            int length=word.codePointCount(0,word.length());
            String compact=SPACE.matcher(Normalizer.normalize(word,Normalizer.Form.NFKC)).replaceAll("");
            if(length<2 || length>32 || compact.isEmpty()) throw invalid("每个关键词需 2 至 32 个字符");
            if(!seen.add(compact)) throw invalid("同一规则中存在重复关键词，请检查空格和全半角");
            result.add(word);
        }
        return List.copyOf(result);
    }

    @SuppressWarnings("unchecked")
    static Change parse(Fields body) {
        body.only("baseVersion","reason","thresholdCents","thresholdBasis","paymentDays","warrantyMonths","checks");
        Basis basis=null;
        if(body.data().containsKey("thresholdBasis")) {
            basis=switch(body.text("thresholdBasis",16)) {
                case "unit_price" -> Basis.unit_price;
                case "line_amount" -> Basis.line_amount;
                default -> throw invalid("请选择单价或行合计预警");
            };
        }
        long cents=body.id("thresholdCents"), days=body.id("paymentDays"), months=body.id("warrantyMonths");
        if(cents>99_999_999_999L || days>90 || months>120)
            throw invalid("预警阈值上限为 999999999.99 元，付款期限 1 至 90 天，质保期 1 至 120 个月");
        var checks=new HashMap<String,Check>();
        for(Object raw:body.list("checks",6)) {
            if(!(raw instanceof Map<?,?> row)) throw invalid("请核对合同规则");
            var fields=new Fields((Map<String,Object>)row).only("code","enabled","keywords","level");
            String code=fields.text("code",32),level=fields.text("level",8);
            if(!ContractReview.CODES.contains(code) || checks.containsKey(code) || !Set.of("high","medium").contains(level))
                throw invalid("请核对合同检查项和关键词等级");
            checks.put(code,new Check(code,fields.flag("enabled"),keywords(fields.data().get("keywords")),level));
        }
        if(checks.size()!=6 || checks.values().stream().noneMatch(Check::enabled))
            throw invalid("请完整配置六项合同规则并至少启用一项");
        var rules=new Contract((int)days,(int)months,ContractReview.CODES.stream().map(checks::get).toList());
        return new Change(cents,body.text("reason",200),rules,basis);
    }

    // Seed only once. Existing local material thresholds and historic submissions stay untouched.
    void seed() {
        if(store.count("SELECT COUNT(*) FROM campus_risk_policy WHERE school_id=1")!=0) return;
        var defaults=new Contract(7,12,ContractReview.CODES.stream()
            .map(code->new Check(code,true,List.of(),"medium")).toList());
        store.db.update("""
            INSERT INTO campus_risk_policy(school_id,version_no,threshold_cents,contract_json,reason,publisher_name)
            SELECT school_id,1,receipt_limit_cents,?,'沿用试点初始阈值及六项合同检查','系统初始化'
            FROM campus_rule_version WHERE school_id=1 ORDER BY version_no DESC LIMIT 1
            """,mapper.writeValueAsString(defaults));
    }
    private List<Policy> load(String filter,Object... args) {
        return store.db.query("""
            SELECT version_no,reason,threshold_cents,contract_json,publisher_name,published_at,
                   COALESCE(threshold_basis,'unit_price')
            FROM campus_risk_policy LEFT JOIN campus_risk_basis USING (school_id,version_no) WHERE school_id=1
            """+filter,(rs,n)->{
                var c=mapper.readValue(rs.getString(4),Contract.class);
                return new Policy(rs.getInt(1),rs.getString(2),rs.getLong(3),c.paymentDays,c.warrantyMonths,c.checks,
                    rs.getString(5),rs.getTimestamp(6).toInstant().toString(),Basis.valueOf(rs.getString(7)));
            },args);
    }
    List<Policy> history() { return load(" ORDER BY version_no DESC"); }
    public Policy current() { return load(" ORDER BY version_no DESC LIMIT 1").getFirst(); }
    Policy version(int version) { return load(" AND version_no=?",version).getFirst(); }
    public long thresholdCents() { return current().thresholdCents; }

    // The submit and publish paths take shared and exclusive school locks, respectively.
    void bind(long revision) {
        int rows=store.db.update("""
            INSERT INTO campus_claim_risk_policy(school_id,revision_id,version_no)
            SELECT school_id,?,version_no FROM campus_risk_policy WHERE school_id=1 ORDER BY version_no DESC LIMIT 1
            """,revision);
        if(rows!=1) throw conflict("风控规则未初始化，暂不能提交");
    }
    Policy forClaim(long revision) {
        return load("""
            AND version_no=COALESCE((SELECT version_no FROM campus_claim_risk_policy
                WHERE school_id=1 AND revision_id=?),1)
            """,revision).getFirst();
    }

    // Adapted from Nexus Kuaiji accounting/review_policy.py (configure): compare
    // expected version within the write transaction, append, never edit, then audit.
    Policy publish(OfficeStore.Account actor,Fields body) {
        var old=current();
        if(body.id("baseVersion")!=old.version) throw conflict("风控规则已更新，请刷新后核对最新版本");
        var next=parse(body);
        var basis=next.thresholdBasis==null ? old.thresholdBasis : next.thresholdBasis;
        if(old.thresholdCents==next.thresholdCents && old.thresholdBasis==basis && old.contract().equals(next.contract))
            throw conflict("规则参数没有变化");
        store.db.update("""
            INSERT INTO campus_risk_policy(school_id,version_no,threshold_cents,contract_json,reason,published_by,publisher_name)
            VALUES(1,?,?,?,?,?,?)
            """,old.version+1,next.thresholdCents,mapper.writeValueAsString(next.contract),next.reason,actor.id(),actor.name());
        store.db.update("INSERT INTO campus_risk_basis(school_id,version_no,threshold_basis) VALUES(1,?,?)",
            old.version+1,basis.name());
        store.audit(actor.id(),"risk_policy_publish",old.version+1);
        return current();
    }

    static byte[] frame(byte[] config,byte[] original) {
        if(config.length<2 || config.length>65536) throw invalid("合同规则超出识别限制");
        return ByteBuffer.allocate(4+config.length+original.length).putInt(config.length).put(config).put(original).array();
    }
}
