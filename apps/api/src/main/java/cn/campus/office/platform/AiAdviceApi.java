package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.ai.CampusAiProvider.Task;
import cn.campus.office.reimbursement.MaterialPolicy;
import static cn.campus.office.platform.OfficeError.*;

@RestController @Profile("local")
class AiAdviceApi {
    private final AdviceInputs inputs;
    private final AdviceJobs jobs;
    AiAdviceApi(AdviceInputs inputs,AdviceJobs jobs) { this.inputs=inputs; this.jobs=jobs; }

    // Start or poll. Every read reconstructs the current authorized evidence, including on a cache hit.
    @PostMapping("/api/v1/ai/advice")
    public AdvicePlan.Report advice(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var plan=inputs.read(ticket.user(),body);
        return jobs.lookup(ticket.user().id(),plan,body);
    }
}

@Service @Profile("local")
class AdviceInputs {
    private final OfficeStore store;
    private final ClaimAccess access;
    private final MaterialCatalog catalog;
    private final AgentCredits agents;
    private final VoucherStore vouchers;
    private final RiskCenterReports contracts;
    private final JointReports joint;

    AdviceInputs(OfficeStore store,ClaimAccess access,MaterialCatalog catalog,AgentCredits agents,
                 VoucherStore vouchers,RiskCenterReports contracts,JointReports joint) {
        this.store=store; this.access=access; this.catalog=catalog; this.agents=agents;
        this.vouchers=vouchers; this.contracts=contracts; this.joint=joint;
    }

    static List<String> materials(Object raw) {
        if(!(raw instanceof List<?> values) || values.size()>8) throw invalid("请核对已选材料份数");
        var result=new ArrayList<String>();
        for(var value:values) {
            if(!(value instanceof String code) || !code.matches("[a-z][a-z0-9_]{1,31}")) throw invalid("材料编码格式有误");
            result.add(code);
        }
        Collections.sort(result);
        return result;
    }

    // Recheck enabled account, current assignment, versions and agent switches before each attempt.
    // The caller leaves this transaction before interacting with the model.
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public AdviceJobs.Projection recheck(long actorId,String scene,AdviceJobs.Target target) {
        var actor=store.user(actorId);
        if(scene.equals("guide")) {
            if(!AgentCredits.member(actor) || actor.has("administrator") || !actor.has("teacher")
                || !agents.policy().info(actor,AgentCredits.find("guide")).enabled()
                || target.guide()==null || target.guide().task()!=Task.CLAIM_GUIDE
                || !target.guideVersion().startsWith(catalog.current().policy().version()+"/")) throw forbidden();
            return new AdviceJobs.Projection(target.guideVersion(),target.guide());
        }
        var plan=read(actor,target.reference(scene));
        if(!plan.enabled()) throw forbidden();
        return new AdviceJobs.Projection(plan.revision(),plan.project());
    }

    static Task voucherTask(List<FinanceReview.DocumentReview> docs,boolean invoiceOn,boolean receiptOn) {
        boolean invoice=false,receipt=false,recognized=false;
        for(var doc:docs) {
            boolean isInvoice="invoice".equals(doc.kind()),isReceipt="receipt".equals(doc.kind());
            recognized|=isInvoice || isReceipt;
            invoice|=isInvoice || "invoice".equals(doc.declared());
            receipt|=isReceipt || "receipt".equals(doc.declared()) || "acceptance".equals(doc.declared());
        }
        if(!recognized || (invoice && !invoiceOn) || (receipt && !receiptOn)) return null;
        return receipt && !invoice?Task.RECEIPT:Task.INVOICE;
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public AdvicePlan read(OfficeStore.Account actor,Map<String,Object> body) {
        if(!AgentCredits.member(actor) || actor.has("administrator")) throw forbidden();
        var f=new Fields(body);
        var scene=f.text("scene",16);
        if(!List.of("guide","supplement","voucher","contract").contains(scene)) throw invalid("不支持该审核场景");
        if(scene.equals("guide")) {
            if(!actor.has("teacher")) throw forbidden();
            f.only("scene","category","amountCents","materials");
            String category=f.text("category",32);
            long cents=f.id("amountCents");
            if(!MaterialPolicy.CATEGORIES.contains(category) || cents>MaterialPolicy.MAX_CENTS) throw invalid("请核对报账类别和金额");
            var selected=materials(body.get("materials"));
            var rule=catalog.preview(category,cents);
            var hints=AdviceMaterials.guide(rule,selected,SchoolModules.current(store).budgets());
            // All amounts in an identical policy band with identical facts can reuse one projection.
            return new AdvicePlan(scene,Task.CLAIM_GUIDE,rule.ruleVersion()+"/"+rule.fromCents(),hints,
                agents.policy().info(actor,AgentCredits.find("guide")).enabled());
        }

        boolean contract=scene.equals("contract");
        if(contract) f.only("scene","claimId","revision","attachmentId");
        else f.only("scene","claimId","revision");
        long id=f.id("claimId");
        var claim=access.get(actor,id);
        if(claim.revision()!=f.id("revision")) throw conflict("报账版本已变化，请重新打开单据");
        var version=claim.id()+"/"+claim.revision()+"/"+claim.ruleVersion()+"/";
        if(scene.equals("supplement") && actor.id()==claim.submitterId()) {
            if(!claim.canResubmit()) throw forbidden();
            var current=catalog.preview(claim.category(),claim.amountCents());
            return new AdvicePlan(scene,Task.SUPPLEMENT,version+"returned/"+current.ruleVersion(),
                AdviceMaterials.returned(claim,current),agents.policy().info(actor,AgentCredits.find("guide")).enabled());
        }
        if(actor.id()==claim.submitterId()) throw forbidden();
        if(contract) {
            if(!"full".equals(access.contractScope(actor,claim))) throw forbidden();
            long file=f.id("attachmentId");
            var docs=contracts.contracts(List.of(id)).getOrDefault(id,List.of());
            var doc=docs.stream().filter(d->d.id()==file).findFirst().orElseThrow(OfficeError::forbidden);
            return new AdvicePlan(scene,Task.CONTRACT,version+file+"/"+doc.taskId()+"/"+doc.attempt()+"/"+doc.state(),
                AdviceEvidence.contract(doc,claim.amountCents(),docs.size()>1),
                doc.analysis()!=null && "ready".equals(doc.state()) && agents.policy().info(actor,AgentCredits.find("contract")).enabled());
        }
        // Finance scope uses the assignment, not just a role name or general access to the claim.
        var finance=access.finance(actor,id);
        var bill=vouchers.view(finance,null);
        var policy=agents.policy();
        if(scene.equals("voucher")) {
            var task=voucherTask(bill.documents(),policy.info(actor,AgentCredits.find("invoice")).enabled(),
                policy.info(actor,AgentCredits.find("receipt")).enabled());
            return new AdvicePlan(scene,task==null?Task.INVOICE:task,
                version+bill.editVersion()+"/"+bill.sourceToken(),AdviceEvidence.voucher(bill),
                task!=null && !"running".equals(bill.status()) && !"not_run".equals(bill.status()));
        }
        var combo=joint.view(finance,bill);
        return new AdvicePlan(scene,Task.SUPPLEMENT,version+combo.editVersion()+"/"+combo.token(),
            AdviceMaterials.supplement(combo),!"running".equals(combo.status()) &&
            !"not_run".equals(combo.status()) && policy.info(actor,AgentCredits.find("guide")).enabled());
    }
}
