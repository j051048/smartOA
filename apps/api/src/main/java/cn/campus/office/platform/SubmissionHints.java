package cn.campus.office.platform;

import cn.campus.office.reimbursement.ApprovalRound;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Private, advisory projection. Never reserve funds, assign a reviewer, or send history to a model. */
@Service @Profile("local")
public class SubmissionHints {
    private final FlowRules flows;
    private final OfficeStore store;
    SubmissionHints(FlowRules flows,OfficeStore store) { this.flows=flows; this.store=store; }
    public record Simulation(List<String> steps,Preference preference) {}
    public record Preference(String category,String projectCode,int count,int sampled) {}
    record Prior(String category,String project) {}

    @Transactional(readOnly=true)
    public Simulation read(Object identity,String category,long cents) {
        if(!(identity instanceof OfficeSecurity.Ticket ticket))return null;
        var owner=ticket.user();
        if(!owner.enabled() || !owner.has("teacher") || owner.has("administrator")
            || owner.has("super_admin") || owner.repairWorker()) return null;
        List<String> steps;
        try { steps=describe(flows.resolve(owner,category,cents).steps()); }
        catch(OfficeError e) {
            if(e.status!=409)throw e;
            // Do not disclose administrator-only details about a conflicting appointment.
            steps=List.of();
        }
        // Only the actor's own approved claims in the present unit. Ignore changed project
        // identities even when the same code gets reused after a budget revision.
        int year=Budgets.currentYear();
        boolean budgets=SchoolModules.current(store).budgets();
        var rows=store.db.query("""
            SELECT c.category,p.project_code FROM campus_claim_revision c
              JOIN campus_archive a ON a.school_id=c.school_id AND a.revision_id=c.id
              LEFT JOIN campus_budget_entry b ON b.school_id=c.school_id AND b.revision_id=c.id
                AND b.phase=2 AND b.kind='spend' AND b.budget_year=?
              LEFT JOIN campus_budget_project historic ON historic.school_id=b.school_id
                AND historic.budget_year=b.budget_year AND historic.version_no=b.version_no AND historic.project_code=b.project_code
              LEFT JOIN campus_budget_project p ON p.school_id=b.school_id AND p.budget_year=b.budget_year
                AND p.version_no=(SELECT MAX(version_no) FROM campus_budget_plan WHERE school_id=1 AND budget_year=?)
                AND p.project_code=b.project_code AND p.unit_id=c.unit_id AND historic.unit_id=c.unit_id AND p.name=historic.name
            WHERE c.school_id=1 AND c.submitter_id=? AND c.unit_id=? AND c.state='approved'
            ORDER BY c.id DESC LIMIT 20
            """,(r,n)->new Prior(r.getString(1),budgets?r.getString(2):null),year,year,owner.id(),owner.unitId());
        return new Simulation(steps,prefer(rows));
    }

    static List<String> describe(List<FlowRules.Step> steps) {
        return steps.stream().filter(s->s.kind().equals("primary")).map(s->{
            long co=steps.stream().filter(x->x.stage()==s.stage()&&x.kind().equals("co")).count();
            return ApprovalRound.steps().get(s.stage()-1)+(co==0?"":"（另有 "+co+" 人会签）");
        }).toList();
    }
    static Preference prefer(List<Prior> history) {
        // Require repeated use and a strict majority. Never guess a project from a single use.
        if(history.size()<2)return null;
        var categories=new HashMap<String,Integer>();
        for(var row:history)categories.merge(row.category,1,Integer::sum);
        for(var entry:categories.entrySet()){
            if(entry.getValue()*2<=history.size())continue;
            String category=entry.getKey();
            var projects=new HashMap<String,Integer>();
            for(var row:history)if(row.project!=null && row.category.equals(category))
                projects.merge(row.project,1,Integer::sum);
            String code=projects.entrySet().stream().filter(e->e.getValue()>=2 && e.getValue()*2>entry.getValue())
                .map(Map.Entry::getKey).findFirst().orElse(null);
            return new Preference(category,code,entry.getValue(),history.size());
        }
        return null;
    }
}
