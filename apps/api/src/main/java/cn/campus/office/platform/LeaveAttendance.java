package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.LeaveFlow.Interval;
import cn.campus.office.platform.LeavePolicy.*;
import cn.campus.office.platform.LeaveHours.*;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class LeaveAttendance {
    private final OfficeStore store;
    private final LeavePolicy policy;
    LeaveAttendance(OfficeStore store,LeavePolicy policy) { this.store=store; this.policy=policy; }

    record Balance(int year,Integer limitMinutes,int heldMinutes,int usedMinutes,Integer remainingMinutes,int requestedMinutes) {}
    record Estimate(int workMinutes,int workDays,int skippedDays,boolean proofRequired,List<Integer> stages,
                    List<Balance> balances,String issue,int policyVersion) {}
    record Quote(Estimate estimate,List<Slice> slices) {}
    record Entry(long userId,String name,String unitName,String kind,int count,int heldMinutes,int usedMinutes,
        int closedMinutes,int overdue,int closing,Integer limitMinutes,Integer remainingMinutes,
        int annualHeldMinutes,int annualUsedMinutes,boolean custom) {}
    record Report(int year,int month,String scope,List<Entry> entries,int version) {}

    private static class Usage {
        int held,used,closed,count,overdue,closing,annualHeld,annualUsed;
        Integer remaining(Integer limit) { return limit==null?null:Math.max(0,limit-annualHeld-annualUsed); }
        void add(String state,int total,int current,boolean past) {
            if(state.equals("pending")) { annualHeld+=total; held+=current; return; }
            annualUsed+=total;
            if(current==0) return;
            used+=current;
            count++;
            switch(state) {
                case "closed" -> closed+=current;
                case "closing" -> closing++;
                case "approved" -> { if(past) overdue++; }
            }
        }
    }

    // Each revision is counted once. Pending time is held; it only becomes used at the last signature.
    // Return reports have no effect until confirmation. Legacy rows use the original weekday baseline.
    private Map<Key,Usage> usage(int year,int month,Long owner,Long unit) {
        var from=LocalDate.of(year,1,1);
        var to=from.plusYears(1);
        var first=month==0?from:from.withMonth(month);
        var last=month==0?to:first.plusMonths(1);
        var now=LeaveFlow.now();
        var totals=new HashMap<Key,Usage>();
        var sql="""
            SELECT l.id,l.owner_id,l.kind,l.state,l.start_at,l.end_at,l.actual_end,p.leave_id AS planned,
                   w.work_date,w.charge_minutes
            FROM campus_leave l
            LEFT JOIN campus_leave_plan p ON p.school_id=l.school_id AND p.leave_id=l.id AND p.revision_no=l.revision_no
            LEFT JOIN campus_leave_work w ON w.school_id=p.school_id AND w.leave_id=p.leave_id AND w.revision_no=p.revision_no
                AND w.work_date>=? AND w.work_date<?
            WHERE l.school_id=1 AND l.state IN ('pending','approved','closing','closed') AND l.start_at<? AND l.end_at>?
                AND (? IS NULL OR l.owner_id=?) AND (? IS NULL OR l.unit_id=?)
            ORDER BY l.id,w.work_date
            """;
        store.db.query(sql,r->{
            long prev=0;
            Usage row=null;
            String state="";
            boolean past=false;
            int total=0,current=0;
            while(r.next()) {
                long id=r.getLong("id");
                var start=r.getObject("start_at",LocalDateTime.class);
                var end=r.getObject("end_at",LocalDateTime.class);
                if(id!=prev) {
                    if(row!=null) row.add(state,total,current,past);
                    prev=id; total=current=0;
                    state=r.getString("state"); past=!end.isAfter(now);
                    row=totals.computeIfAbsent(new Key(r.getLong("owner_id"),r.getString("kind")),k->new Usage());
                }
                if("closed".equals(state)) end=earlier(end,r.getObject("actual_end",LocalDateTime.class));
                if(r.getObject("planned")==null) {
                    total=LeaveHours.legacy(later(start,from.atStartOfDay()),earlier(end,to.atStartOfDay()));
                    current=LeaveHours.legacy(later(start,first.atStartOfDay()),earlier(end,last.atStartOfDay()));
                } else {
                    var date=r.getObject("work_date",LocalDate.class);
                    if(date==null) continue;
                    int charge=Math.min(r.getInt("charge_minutes"),LeaveHours.workOn(date,start,end));
                    total+=charge;
                    if(month==0 || date.getMonthValue()==month) current+=charge;
                }
            }
            if(row!=null) row.add(state,total,current,past);
            return null;
        },from,to,to.atStartOfDay(),from.atStartOfDay(),owner,owner,unit,unit);
        return totals;
    }
    private static LocalDateTime earlier(LocalDateTime a,LocalDateTime b) { return a.isBefore(b)?a:b; }
    private static LocalDateTime later(LocalDateTime a,LocalDateTime b) { return a.isAfter(b)?a:b; }

    Report report(Account actor,int year,int month,boolean mine) {
        if(month<0 || month>12) throw invalid("月份须在 1 到 12 之间，全年传 0");
        LeavePolicy.year(year);
        boolean school=!mine && (LeavePolicy.manager(actor) || actor.has("school_leader"));
        boolean unit=!mine && !school && (actor.has("department_head") || actor.has("supervising_leader"));
        if(!school && !unit && !actor.has("teacher")) throw forbidden();
        Long owner=school || unit?null:actor.id();
        var config=policy.config(year,owner);
        var totals=usage(year,month,owner,unit?actor.unitId():null);
        var entries=new ArrayList<Entry>();
        for(var person:store.accounts(owner)) {
            if(unit && person.unitId()!=actor.unitId()) continue;
            for(String kind:LeaveHours.KINDS) {
                var key=new Key(person.id(),kind);
                if(!(person.enabled() && person.has("teacher")) && !totals.containsKey(key)) continue;
                var u=totals.getOrDefault(key,new Usage());
                Integer limit=config.limit(key);
                entries.add(new Entry(person.id(),person.name(),person.unitName(),kind,u.count,u.held,u.used,
                    u.closed,u.overdue,u.closing,limit,u.remaining(limit),u.annualHeld,u.annualUsed,config.quotas().containsKey(key)));
            }
        }
        return new Report(year,month,school?"school":unit?"unit":"self",entries,policy.version());
    }

    Quote quote(long user,String kind,Interval input) {
        if(input.minutes()>366L*1440) throw invalid("一次请假最多 366 天，请分段申请");
        var key=new Key(user,kind);
        var configs=new LinkedHashMap<Integer,Config>();
        var days=new HashMap<LocalDate,Boolean>();
        for(int y=input.start().getYear();y<=input.end().minusMinutes(1).getYear();y++) {
            var config=policy.config(y,user);
            configs.put(y,config);
            for(var date:config.days()) days.put(LocalDate.parse(date.date()),date.working());
        }
        var calculation=LeaveHours.calculate(input,days);
        int m=calculation.minutes();
        var rule=configs.get(input.start().getYear()).rules().get(kind);
        List<Balance> balances=new ArrayList<>();
        String issue="";
        for(var item:configs.entrySet()) {
            int year=item.getKey();
            var u=usage(year,0,user,null).getOrDefault(key,new Usage());
            Integer limit=item.getValue().limit(key);
            Integer remaining=u.remaining(limit);
            int requested=calculation.minutes(year);
            if(remaining!=null && requested>remaining) issue=year+" 年"+kind+"额度不足，请调整时间或联系管理员";
            if(m==0 && (rule.enforced() || limit!=null)) issue="所选时段没有应计工时，请核对校历和工作时间";
            balances.add(new Balance(year,limit,u.annualHeld,u.annualUsed,remaining,requested));
        }
        return new Quote(new Estimate(m,calculation.slices().size(),calculation.skippedDays(),rule.proof(m),
            rule.stages(m),balances,issue,policy.version()),calculation.slices());
    }
}
