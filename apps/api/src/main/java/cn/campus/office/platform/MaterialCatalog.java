package cn.campus.office.platform;

import java.util.*;
import cn.campus.office.platform.MaterialRules.*;
import cn.campus.office.reimbursement.MaterialPolicy;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import static cn.campus.office.platform.OfficeError.*;

@Service
@Profile("local")
public class MaterialCatalog {
    private final OfficeStore store;
    private final ObjectMapper mapper;
    private final MaterialPolicy guidance;
    MaterialCatalog(OfficeStore store,ObjectMapper mapper,MaterialPolicy guidance) {
        this.store=store; this.mapper=mapper; this.guidance=guidance;
    }

    record Policy(int version,String name,String publishedAt,String publisher,List<Rule> rules,boolean formal,String basis) {}
    record Edition(long id,long receiptLimit,Policy policy) {
        Rule match(String category,long cents) {
            return new MaterialRules(policy.name,policy.rules).match(category,cents);
        }
        void checkSubmission(long ruleVersion,String category,long cents) {
            if(policy.version!=ruleVersion) throw conflict("材料规则已更新，请刷新后重新核对");
            if(policy.formal && !match(category,cents).confirmed())
                throw conflict("此金额档尚未确认，请先保存草稿并联系财务核定材料清单");
        }
    }
    public record Preview(String category,long amountCents,String band,boolean reviewRequired,boolean canSubmit,
        List<String> notices,List<String> approvalSteps,int ruleVersion,String policyName,List<Requirement> requirements,
        boolean formal,boolean confirmed,long fromCents,long toCents) {}

    MaterialRules decode(int version,String json) {
        var data=mapper.readValue(json,new TypeReference<Map<String,Object>>(){});
        // Version 1 was created before typed evidence existed. Do not rewrite it in the database.
        if(version==1 && "local_pilot".equals(data.get("mode")) && Objects.equals(data.get("minFiles"),1)
            && Objects.equals(data.get("maxFiles"),8) && Boolean.TRUE.equals(data.get("manualReview")))
            return MaterialRules.pilot();
        if(version>1 && "campus_materials".equals(data.get("mode"))) return MaterialRules.parse(new Fields(data));
        throw conflict("材料规则版本不可用，请联系管理员");
    }

    private enum Scope { CURRENT, HISTORY, IN_REVIEW, VERSION }
    private List<Edition> load(Scope scope,Object... args) {
        String filter=switch(scope) {
            case CURRENT -> " ORDER BY v.version_no DESC LIMIT 1";
            case HISTORY -> " ORDER BY v.version_no DESC";
            case VERSION -> " AND v.version_no=?";
            case IN_REVIEW -> """
                AND EXISTS (SELECT 1 FROM campus_claim_revision c
                    WHERE c.school_id=v.school_id AND c.rule_version_id=v.id AND c.state='in_review')
                """;
        };
        return store.db.query("""
            SELECT v.id,v.version_no,v.receipt_limit_cents,v.policy_json,v.published_at,u.display_name,f.basis
            FROM campus_rule_version v JOIN campus_user u ON u.school_id=v.school_id AND u.id=v.published_by
            LEFT JOIN campus_material_release f ON f.school_id=v.school_id AND f.rule_version_id=v.id
            WHERE v.school_id=1
            """+filter,(rs,n)->{
            int version=rs.getInt(2);
            var config=decode(version,rs.getString(4));
            String basis=rs.getString(7);
            var policy=new Policy(version,config.name(),rs.getTimestamp(5).toInstant().toString(),rs.getString(6),
                config.rules(),basis!=null,Objects.requireNonNullElse(basis,""));
            return new Edition(rs.getLong(1),rs.getLong(3),policy);
        },args);
    }
    Edition archivedEdition(int version) {
        return load(Scope.VERSION,version).stream().findFirst().orElseThrow(()->conflict("找不到本单的材料制度版本"));
    }
    Edition current() {
        return load(Scope.CURRENT).stream().findFirst().orElseThrow(()->conflict("尚未初始化材料规则"));
    }
    List<Policy> history() { return load(Scope.HISTORY).stream().map(Edition::policy).toList(); }

    record Reminder(String category,long fromCents,long toCents,int requesters,int ruleVersion) {}
    record ReminderResult(String state,int ruleVersion) {}
    private static String requestKey(Rule r) { return "policy.request."+r.category()+"."+r.fromCents(); }

    // The draft writer already holds the school read lock and the teacher row lock.
    ReminderResult remind(long user,DraftInput.Form form) {
        if(form.amountCents()<=0 || form.ruleVersion()==null) throw invalid("请先保存金额并核对当前材料清单");
        var edition=current();
        int version=edition.policy.version;
        var rule=edition.match(form.category(),form.amountCents());
        if(!edition.policy.formal || rule.confirmed()) return new ReminderResult("ready",version);
        if(form.ruleVersion()!=version) return new ReminderResult("changed",version);
        String key=requestKey(rule);
        if(store.count("""
            SELECT COUNT(*) FROM campus_audit WHERE school_id=1 AND event_code=? AND object_id=? AND actor_id=?
            """,key,edition.id,user)>0) return new ReminderResult("already",version);
        store.audit(user,key,edition.id);
        return new ReminderResult("sent",version);
    }

    List<Reminder> reminders() {
        var edition=current();
        if(!edition.policy.formal || edition.policy.rules.stream().allMatch(Rule::confirmed)) return List.of();
        var counts=new HashMap<String,Integer>();
        store.db.query("""
            SELECT event_code,COUNT(DISTINCT actor_id) FROM campus_audit
            WHERE school_id=1 AND event_code LIKE 'policy.request.%' AND object_id=? GROUP BY event_code
            """,rs->{ counts.put(rs.getString(1),rs.getInt(2)); },edition.id);
        return edition.policy.rules.stream().filter(r->!r.confirmed() && counts.containsKey(requestKey(r)))
            .map(r->new Reminder(r.category(),r.fromCents(),r.toCents(),counts.get(requestKey(r)),edition.policy.version)).toList();
    }

    public boolean ready() {
        return store.count("""
            SELECT COUNT(*) FROM campus_material_release f JOIN campus_rule_version v
              ON f.school_id=v.school_id AND f.rule_version_id=v.id
            WHERE v.school_id=1 AND v.version_no=(SELECT MAX(version_no) FROM campus_rule_version WHERE school_id=1)
              AND f.band_count=f.confirmed_count
            """)==1;
    }

    boolean formal(long ruleVersion) {
        return store.count("""
            SELECT COUNT(*) FROM campus_material_release f JOIN campus_rule_version v
              ON f.school_id=v.school_id AND f.rule_version_id=v.id
            WHERE v.school_id=1 AND v.version_no=?
            """,ruleVersion)==1;
    }

    void checkSubmission(long ruleVersion,String category,long cents) {
        current().checkSubmission(ruleVersion,category,cents);
    }

    public Preview preview(String category,long cents) {
        var base=guidance.preview(category,cents);
        var edition=current();
        var rule=edition.match(category,cents);
        var notices=edition.policy.formal
            ? guidance.formalNotices(rule.fromCents(),rule.toCents(),rule.confirmed()) : base.notices();
        return new Preview(category,cents,base.band(),base.reviewRequired(),base.canSubmit(),notices,base.approvalSteps(),
            edition.policy.version,edition.policy.name,rule.requirements(),edition.policy.formal,rule.confirmed(),
            rule.fromCents(),rule.toCents());
    }

    private record Candidate(Edition previous,MaterialRules config,boolean formal,String basis) {}
    private Candidate candidate(Fields body) {
        var previous=current();
        if(body.id("baseVersion")!=previous.policy.version) throw conflict("规则已更新，请刷新后重新核对");
        boolean formal=body.data().containsKey("formal") && body.flag("formal");
        if(previous.policy.formal && !formal) throw conflict("已启用正式制度，不能恢复为试点规则");
        if(formal && !body.flag("confirmFormal")) throw invalid("请确认依据校方制度发布");
        if(!formal && (body.data().containsKey("basis") || body.data().containsKey("confirmFormal")))
            throw invalid("试点发布不接受正式制度确认信息");
        String basis=formal?body.text("basis",200):"";
        return new Candidate(previous,MaterialRules.parse(body),formal,basis);
    }

    MaterialImpact.View impact(Fields body) {
        var proposal=candidate(body);
        var impact=new MaterialImpact(proposal.previous,proposal.config,proposal.formal);
        var frozen=new HashMap<Long,Edition>();
        for(var edition:load(Scope.IN_REVIEW)) frozen.put(edition.id,edition);
        store.db.query(MaterialImpact.OPEN_FORMS,rs->{
            String codes=rs.getString("codes");
            var files=codes==null?List.<String>of():List.of(mapper.readValue(codes,String[].class));
            impact.count(rs.getString("kind"),rs.getString("category"),rs.getLong("cents"),files,
                frozen.get(rs.getLong("rule_version_id")));
        });
        return impact.view();
    }

    // Validate again under the school's exclusive lock. Never trust a client's preview.
    Policy publish(long actor,Fields body) {
        var proposal=candidate(body);
        var previous=proposal.previous;
        var config=proposal.config;
        boolean formal=proposal.formal;
        var payload=mapper.writeValueAsString(Map.of("mode","campus_materials","name",config.name(),
            "manualReview",true,"formal",formal,"rules",config.rules()));
        store.db.update("""
            INSERT INTO campus_rule_version(school_id,version_no,receipt_limit_cents,policy_json,published_by)
            VALUES(1,?,?,?,?)
            """,previous.policy.version+1,previous.receiptLimit,payload,actor);
        long id=store.insertedId();
        if(formal) store.db.update("""
            INSERT INTO campus_material_release(school_id,rule_version_id,basis,band_count,confirmed_count)
            VALUES(1,?,?,?,?)
            """,id,proposal.basis,config.rules().size(),config.rules().stream().filter(Rule::confirmed).count());
        store.audit(actor,"policy_publish",id);
        return current().policy;
    }
}
