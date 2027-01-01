package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.Budgets.*;
import static cn.campus.office.platform.OfficeError.*;

/** All writes join the caller's transaction. School lock precedes revision then year lock. */
@Service @Profile("local")
class BudgetService {
    private final OfficeStore store;
    private final JdbcTemplate db;
    BudgetService(OfficeStore store) { this.store=store; db=store.db; }

    private record Usage(long held,long spent) {}
    private static final Usage EMPTY=new Usage(0,0);
    // A revision contributes exactly once. Its original project survives all later plan edits.
    private Map<String,Usage> usage(int year) {
        var result=new HashMap<String,Usage>();
        db.query("""
            SELECT h.project_code,
                SUM(CASE WHEN t.id IS NULL THEN c.amount_cents ELSE 0 END),
                SUM(CASE WHEN t.kind='spend' THEN c.amount_cents ELSE 0 END)
            FROM campus_budget_entry h
            JOIN campus_claim_revision c ON c.school_id=h.school_id AND c.id=h.revision_id
            LEFT JOIN campus_budget_entry t ON t.school_id=h.school_id AND t.revision_id=h.revision_id AND t.phase=2
            WHERE h.school_id=1 AND h.budget_year=? AND h.phase=1 GROUP BY h.project_code
            """,r->{ result.put(r.getString(1),new Usage(r.getLong(2),r.getLong(3))); },year);
        db.query("""
            SELECT project_code,SUM(held_cents) FROM campus_purchase
            WHERE school_id=1 AND budget_year=? AND held_cents>0 GROUP BY project_code
            """,r->{ result.merge(r.getString(1),new Usage(r.getLong(2),0),(a,b)->new Usage(a.held+b.held,a.spent)); },year);
        db.query("""
            SELECT project_code,SUM(held_cents) FROM campus_travel
            WHERE school_id=1 AND budget_year=? AND held_cents>0 GROUP BY project_code
            """,r->{result.merge(r.getString(1),new Usage(r.getLong(2),0),(a,b)->new Usage(a.held+b.held,a.spent));},year);
        return result;
    }
    private static Balance total(long limit,List<Balance> parts,int percent) {
        return Balance.of(limit,parts.stream().mapToLong(Balance::heldCents).sum(),
            parts.stream().mapToLong(Balance::spentCents).sum(),percent);
    }
    private record Line(long unitId,String unitName,long limit,Project project) {}
    private List<Unit> units(int year,Edition policy,boolean snapshot) {
        Map<String,Usage> used=snapshot?Map.of():usage(year);
        int percent=policy.warningPercent();
        var grouped=new LinkedHashMap<Long,List<Line>>();
        db.query("""
            SELECT u.unit_id,u.unit_name,u.limit_cents,p.project_code,p.name,p.limit_cents,
                p.opening_held_cents,p.opening_spent_cents
            FROM campus_budget_project p JOIN campus_budget_unit u
              USING(school_id,budget_year,version_no,unit_id)
            WHERE p.school_id=1 AND p.budget_year=? AND p.version_no=? ORDER BY u.unit_id,p.project_code
            """,r->{
            String code=r.getString(4);
            Usage exposure=snapshot?new Usage(r.getLong(7),r.getLong(8)):used.getOrDefault(code,EMPTY);
            var project=new Project(code,r.getString(5),Balance.of(r.getLong(6),exposure.held,exposure.spent,percent));
            var line=new Line(r.getLong(1),r.getString(2),r.getLong(3),project);
            grouped.computeIfAbsent(line.unitId,k->new ArrayList<>()).add(line);
        },year,policy.version());
        return grouped.values().stream().map(lines->{
            var unit=lines.getFirst();
            var projects=lines.stream().map(Line::project).toList();
            return new Unit(unit.unitId,unit.unitName,total(unit.limit,projects.stream().map(Project::balance).toList(),percent),projects);
        }).toList();
    }

    Overview overview(int year,Integer version) {
        if(year<1000 || year>9999 || (version!=null && version<1)) throw invalid("请检查年度与版本");
        var years=db.queryForList("SELECT DISTINCT budget_year FROM campus_budget_plan WHERE school_id=1 ORDER BY budget_year DESC",Integer.class);
        boolean required=years.stream().anyMatch(y->y<=year);
        var directory=db.query("SELECT id,name FROM campus_org_unit WHERE school_id=1 ORDER BY id",
            (r,n)->new Department(r.getLong(1),r.getString(2)));
        var history=db.query("""
            SELECT version_no,reason,actor_name,created_at,limit_cents,warning_percent
            FROM campus_budget_plan WHERE school_id=1 AND budget_year=? ORDER BY version_no DESC
            """,(r,n)->new Edition(r.getInt(1),r.getString(2),r.getString(3),r.getTimestamp(4).toInstant().toString(),
                r.getLong(5),r.getInt(6)),year);
        if(version==null && history.isEmpty())
            return new Overview(year,currentYear(),0,80,required,new Balance(0,0,0,0,"normal"),List.of(),directory,history,years);
        var policy=history.stream().filter(h->version==null || h.version()==version).findFirst().orElseThrow(OfficeError::missing);
        var units=units(year,policy,version!=null);
        var balance=total(policy.limitCents(),units.stream().map(Unit::balance).toList(),policy.warningPercent());
        return new Overview(year,currentYear(),policy.version(),policy.warningPercent(),required,balance,units,directory,history,years);
    }

    Options options(Account actor) {
        var current=overview(currentYear(),null);
        var projects=current.units().stream().filter(u->u.unitId()==actor.unitId()).flatMap(u->u.projects().stream()).toList();
        return new Options(current.year(),current.version(),current.required(),actor.unitId(),actor.unitName(),current.warningPercent(),projects);
    }

    private record ProjectRow(long unit,Allocation project,Balance opening) {}
    Overview publish(Account actor,Plan plan) {
        int year=plan.year(), version=plan.baseVersion()+1;
        var old=overview(year,null);
        plan.check(old);
        db.update("""
            INSERT INTO campus_budget_plan(school_id,budget_year,version_no,limit_cents,warning_percent,reason,actor_id,actor_name)
            VALUES(1,?,?,?,?,?,?,?)
            """,year,version,plan.limit(),plan.percent(),plan.reason(),actor.id(),actor.name());
        var names=new HashMap<Long,String>();
        old.directory().forEach(d->names.put(d.unitId(),d.unitName()));
        var balances=new HashMap<String,Balance>();
        old.units().forEach(u->u.projects().forEach(p->balances.put(p.code(),p.balance())));
        var rows=new ArrayList<ProjectRow>();
        db.batchUpdate("""
            INSERT INTO campus_budget_unit(school_id,budget_year,version_no,unit_id,unit_name,limit_cents) VALUES(1,?,?,?,?,?)
            """,plan.units(),200,(s,u)->{
            s.setInt(1,year); s.setInt(2,version); s.setLong(3,u.id()); s.setString(4,names.get(u.id())); s.setLong(5,u.limit());
        });
        for(var u:plan.units()) for(var p:u.projects()) rows.add(new ProjectRow(u.id(),p,balances.get(p.code())));
        db.batchUpdate("""
            INSERT INTO campus_budget_project(school_id,budget_year,version_no,unit_id,project_code,name,limit_cents,
                opening_held_cents,opening_spent_cents) VALUES(1,?,?,?,?,?,?,?,?)
            """,rows,250,(s,row)->{
            s.setInt(1,year); s.setInt(2,version); s.setLong(3,row.unit); s.setString(4,row.project.code());
            s.setString(5,row.project.name()); s.setLong(6,row.project.limit());
            s.setLong(7,row.opening==null?0:row.opening.heldCents());
            s.setLong(8,row.opening==null?0:row.opening.spentCents());
        });
        store.audit(actor.id(),"budget_publish",year);
        return overview(year,null);
    }

    // Adapted from nexus-ai-command enterprise_call_budget: lock the scope, then read
    // current obligations under READ COMMITTED. Publishing takes the exclusive school lock.
    private Overview lockYear(int year) {
        return lockYear(year,YearLock.EXCLUSIVE);
    }
    private enum Settlement { RELEASE, LINKED_SPEND, CONVERT_ONLY }
    private enum YearLock { EXCLUSIVE, SHARED }
    private Overview lockYear(int year,YearLock mode) {
        String lock=mode==YearLock.SHARED?"FOR SHARE":"FOR UPDATE";
        db.queryForList("""
            SELECT version_no FROM campus_budget_plan WHERE school_id=1 AND budget_year=?
            ORDER BY version_no DESC LIMIT 1
            """+lock,Integer.class,year);
        return overview(year,null);
    }
    private void entry(Account actor,long id,String kind,Choice choice,long balance,boolean warning) {
        db.update("""
            INSERT INTO campus_budget_entry(school_id,revision_id,phase,kind,budget_year,version_no,
                project_code,actor_id,actor_name,available_after_cents,warning) VALUES(1,?,?,?,?,?,?,?,?,?,?)
            """,id,kind.equals("hold")?1:2,kind,choice.year(),choice.version(),choice.projectCode(),actor.id(),actor.name(),balance,warning);
    }
    void hold(Account actor,long id,long amount,Choice choice) {
        int y=db.queryForObject("SELECT created_at FROM campus_claim_revision WHERE school_id=1 AND id=?",
            (r,n)->year(r.getTimestamp(1).toInstant()),id);
        var current=lockYear(y);
        if(!current.required() && choice==null) return;
        var checked=reserve(actor,amount,choice,current);
        entry(actor,id,"hold",choice,checked.available,checked.warning);
    }
    record Checked(long available,boolean warning) {}
    Checked reservePurchase(Account actor,long amount,Choice choice) {
        return reserve(actor,amount,choice,lockYear(currentYear()));
    }
    private Checked reserve(Account actor,long amount,Choice choice,Overview current) {
        int y=current.year();
        if(current.version()==0) throw conflict("当年预算尚未发布，请联系财务");
        if(choice==null || choice.year()!=y || choice.version()!=current.version())
            throw conflict("请选择当年最新预算中的经费项目，请刷新后重试");
        var unit=current.units().stream().filter(u->u.unitId()==actor.unitId()).findFirst()
            .orElseThrow(()->conflict("本部门尚未分配经费，请联系财务"));
        var funds=unit.project(choice.projectCode()).balance();
        int percent=current.warningPercent();
        boolean warning=funds.reserve(amount,percent,"项目");
        warning|=unit.balance().reserve(amount,percent,"部门");
        warning|=current.balance().reserve(amount,percent,"年度");
        return new Checked(funds.availableCents()-amount,warning);
    }
    void travelEntry(Account actor,long id,String kind,long cents,long available) {
        db.update("""
            INSERT INTO campus_travel_fund(school_id,travel_id,kind,amount_cents,actor_id,available_after_cents)
            VALUES(1,?,?,?,?,?)
            """,id,kind,cents,actor.id(),available);
    }
    // Hold the unused portion until final approval. A return can thus restore the original reservation.
    void moveTravel(Account actor,long trip,Choice choice,long amount,Long claim,boolean restore,boolean warning) {
        if(amount==0)return;
        var current=lockYear(choice.year());
        var balance=current.units().stream().flatMap(u->u.projects().stream()).filter(p->p.code().equals(choice.projectCode()))
            .findFirst().orElseThrow(()->conflict("出差经费项目已变更，请联系财务")).balance();
        long available=balance.availableCents();
        if(restore) {
            if(available<amount || db.update("UPDATE campus_travel SET held_cents=held_cents+? WHERE school_id=1 AND id=? AND amount_cents>=held_cents+?",
                amount,trip,amount)!=1) throw conflict("差旅预占恢复异常，请核对经费");
            travelEntry(actor,trip,"hold",amount,available-amount);
        } else {
            if(db.update("UPDATE campus_travel SET held_cents=held_cents-? WHERE school_id=1 AND id=? AND held_cents>=?",
                    amount,trip,amount)!=1) throw conflict("差旅预占不足");
            travelEntry(actor,trip,"release",amount,available+amount);
            if(claim!=null)entry(actor,claim,"hold",choice,available,warning);
        }
    }
    void purchaseEntry(Account actor,long id,String kind,long cents,long available) {
        db.update("""
            INSERT INTO campus_purchase_fund(school_id,purchase_id,kind,amount_cents,actor_id,available_after_cents)
            VALUES(1,?,?,?,?,?)
            """,id,kind,cents,actor.id(),available);
    }
    // Reserve -> claim is a transfer within the original budget year, even after a plan revision.
    void movePurchase(Account actor,long id,Choice choice,long amount,Long claim,boolean restore,boolean warning) {
        var current=lockYear(choice.year());
        var funds=current.units().stream().flatMap(u->u.projects().stream())
            .filter(p->p.code().equals(choice.projectCode())).findFirst()
            .orElseThrow(()->conflict("请核对采购原预算项目")).balance();
        if(restore) {
            if(funds.availableCents()<amount) throw conflict("无法恢复采购预占，请核对经费");
            db.update("UPDATE campus_purchase SET held_cents=held_cents+? WHERE school_id=1 AND id=?",amount,id);
            purchaseEntry(actor,id,"hold",amount,funds.availableCents()-amount);
        } else {
            if(db.update("UPDATE campus_purchase SET held_cents=held_cents-? WHERE school_id=1 AND id=? AND held_cents>=?",
                amount,id,amount)!=1) throw conflict("采购预占余额不足");
            purchaseEntry(actor,id,"release",amount,funds.availableCents()+amount);
            if(claim!=null) entry(actor,claim,"hold",choice,funds.availableCents(),warning);
        }
    }
    // A stand-alone final approval moves held -> spent on the same project.
    // The available balance is unchanged. No later operation in this transaction
    // may release a reservation or take an exclusive year lock (travel can do both).
    void spendHeld(Account actor,ClaimAccess.Claim claim) {
        settle(actor,claim,Settlement.CONVERT_ONLY);
    }
    void settle(Account actor,ClaimAccess.Claim claim,boolean spend) {
        settle(actor,claim,spend?Settlement.LINKED_SPEND:Settlement.RELEASE);
    }
    private void settle(Account actor,ClaimAccess.Claim claim,Settlement operation) {
        var source=claim.budget();
        if(source==null) return;
        if(!"held".equals(source.state())) throw conflict("该笔经费已处理，请刷新单据");
        // Settle in the submission year, even after rollover or a change of department.
        // The revision is already locked exclusively. A concurrent conversion
        // on another revision preserves held + spent. Any hold, release, plan
        // revision or linked settlement must wait for all conversions to commit.
        var current=lockYear(source.year(),operation==Settlement.CONVERT_ONLY?YearLock.SHARED:YearLock.EXCLUSIVE);
        boolean spend=operation!=Settlement.RELEASE;
        var funds=current.units().stream().flatMap(u->u.projects().stream()).filter(p->p.code().equals(source.projectCode()))
            .findFirst().orElseThrow(()->conflict("原经费项目不存在")).balance();
        if(funds.heldCents()<claim.amountCents()) throw conflict("占用金额异常，请核对原经费流水");
        var choice=new Choice(source.year(),source.version(),source.projectCode());
        entry(actor,claim.id(),spend?"spend":"release",choice,funds.availableCents()+(spend?0:claim.amountCents()),source.warning());
    }

    Ledger ledger(int year,Long unitId,String project,String kind,String query,int page,int size) {
        if(year<1000 || year>9999 || page<1 || size<1 || size>50 || (unitId!=null && unitId<1)
            || query.codePointCount(0,query.length())>60 || !Set.of("","hold","release","spend").contains(kind))
            throw invalid("请检查流水筛选条件");
        var jdbc=new NamedParameterJdbcTemplate(db);
        var args=new HashMap<String,Object>();
        args.put("year",year); args.put("size",size); args.put("offset",(page-1L)*size);
        String from=" FROM campus_budget_journal e WHERE e.school_id=1 AND e.budget_year=:year";
        if(unitId!=null) { from+=" AND e.unit_id=:unit"; args.put("unit",unitId); }
        if(!project.isEmpty()) { from+=" AND e.project_code=:code"; args.put("code",code(project)); }
        if(!kind.isEmpty()) { from+=" AND e.kind=:kind"; args.put("kind",kind); }
        if(!query.isBlank()) {
            from+=" AND LOCATE(:q,CONCAT_WS(' ',e.claim_no,e.unit_name,e.project_code,e.name))>0";
            args.put("q",query.strip());
        }
        var monthly=jdbc.query("""
            SELECT DATE_FORMAT(e.created_at + INTERVAL 8 HOUR,'%Y-%m'),SUM(IF(e.kind='hold',e.amount_cents,0)),
                SUM(IF(e.kind='release',e.amount_cents,0)),SUM(IF(e.kind='spend',e.amount_cents,0)),COUNT(*)
            """+from+" GROUP BY 1 ORDER BY 1",args,
            (r,n)->new Movement(r.getString(1),r.getLong(2),r.getLong(3),r.getLong(4),r.getLong(5)));
        long total=monthly.stream().mapToLong(Movement::entries).sum();
        var rows=jdbc.query("""
            SELECT e.id,e.unit_id,e.unit_name,e.project_code,e.name,e.claim_no,e.revision_no,e.kind,e.amount_cents,
                e.available_after_cents,e.actor_name,e.created_at,e.warning
            """+from+" ORDER BY e.created_at DESC,e.id DESC LIMIT :size OFFSET :offset",args,
            (r,n)->new Event(r.getLong(1),year,r.getLong(2),r.getString(3),r.getString(4),r.getString(5),
                r.getString(6),r.getInt(7),r.getString(8),r.getLong(9),r.getLong(10),r.getString(11),
                r.getTimestamp(12).toInstant().toString(),r.getBoolean(13)));
        return new Ledger(page,total,size,rows,monthly);
    }
}
