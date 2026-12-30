package cn.campus.office.platform;

import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.reimbursement.MaterialPolicy.MAX_CENTS;

/** Amounts in fen. Limits are tied to the approved application and never silently truncated. */
final class TravelRules {
    private TravelRules() {}
    record Policy(int version,long lodgingCents,long mealCents,long localCents,int maxDays,int advancePercent,String note) {
        static Policy parse(Fields f) {
            f.only("version","lodgingCents","mealCents","localCents","maxDays","advancePercent","note");
            return new Policy((int)Budgets.number(f,"version",0,Integer.MAX_VALUE-1),money(f,"lodgingCents"),
                money(f,"mealCents"),money(f,"localCents"),(int)Budgets.number(f,"maxDays",1,365),
                (int)Budgets.number(f,"advancePercent",0,100),f.text("note",500));
        }
    }
    static long money(Fields f,String name) { return Budgets.number(f,name,0,MAX_CENTS); }
    static LocalDate date(Fields f,String name) {
        try { return LocalDate.parse(f.text(name,10)); }
        catch(DateTimeException e) {throw invalid("请核对行程日期，按年-月-日填写");}
    }
    record Apply(String request,int policy,String origin,String destination,LocalDate start,LocalDate end,
                 String reason,long amount,long advance,Budgets.Choice budget) {
        static Apply parse(Map<String,Object> data) {
            var f=new Fields(data).only("requestId","policyVersion","origin","destination","start","end","reason",
                "amountCents","advanceCents","budgetYear","budgetVersion","projectCode");
            var choice=Budgets.Choice.parse(data);
            if(choice==null) throw invalid("请选择出差经费项目");
            return new Apply(AnnouncementRules.requestId(f),(int)Budgets.number(f,"policyVersion",1,Integer.MAX_VALUE),
                f.text("origin",80),f.text("destination",80),date(f,"start"),date(f,"end"),f.text("reason",500),
                Budgets.number(f,"amountCents",1,MAX_CENTS),money(f,"advanceCents"),choice);
        }
        void check(Policy rule,LocalDate today) {
            if(rule.version==0 || policy!=rule.version) throw conflict("请按财务最新发布的出差标准重新核对");
            if(origin.equalsIgnoreCase(destination)) throw invalid("出发地和目的地不能相同");
            if(start.isBefore(today)||end.isBefore(start)||end.isAfter(start.plusDays(rule.maxDays-1)))
                throw invalid("请在出发前申请，行程不得超过 "+rule.maxDays+" 天");
            if(advance>amount*rule.advancePercent/100) throw invalid("借款超过核定比例，最高可借 "+
                FinanceReview.yuan(amount*rule.advancePercent/100)+" 元");
        }
    }
    record Leg(String date,String from,String to,String mode,long amountCents) {}
    record Expense(List<Leg> legs,long lodgingCents,long mealCents,long localCents) {
        long total() {return lodgingCents+mealCents+localCents+legs.stream().mapToLong(Leg::amountCents).sum();}
        @SuppressWarnings("unchecked")
        static Expense read(Fields f,Policy p,String origin,String destination,LocalDate start,LocalDate end,long ceiling) {
            long days=ChronoUnit.DAYS.between(start,end)+1;
            var legs=new ArrayList<Leg>();
            var current=origin;
            var day=start;
            boolean visited=false;
            for(var item:f.list("legs",20)) {
                if(!(item instanceof Map<?,?> m)) throw invalid("请逐段录入实际行程");
                var row=new Fields((Map<String,Object>)m).only("date","from","to","mode","amountCents");
                var when=date(row,"date");
                String from=row.text("from",80),to=row.text("to",80);
                int line=legs.size()+1;
                if(when.isBefore(day)||when.isAfter(end)||legs.isEmpty()&&!when.equals(start))
                    throw invalid("第 "+line+" 段日期与批准行程或先后顺序不符");
                if(!from.equalsIgnoreCase(current)||from.equalsIgnoreCase(to))
                    throw invalid("第 "+line+" 段请从 "+current+" 出发并核实到达地");
                if(to.equalsIgnoreCase(destination)) visited=true;
                day=when; current=to;
                legs.add(new Leg(day.toString(),from,to,row.text("mode",20),money(row,"amountCents")));
            }
            if(!visited||!current.equalsIgnoreCase(origin)||!day.equals(end))
                throw invalid("须到达获批目的地，并在结束日返回出发地");
            var report=new Expense(legs,money(f,"lodgingCents"),money(f,"mealCents"),money(f,"localCents"));
            limit(report.lodgingCents,p.lodgingCents*(days-1),"住宿费");
            limit(report.mealCents,p.mealCents*days,"伙食费");
            limit(report.localCents,p.localCents*days,"市内交通费");
            if(report.total()<=0) throw invalid("请填写实际差旅费用");
            limit(report.total(),ceiling,"差旅报销总额");
            return report;
        }
        private static void limit(long actual,long ceiling,String field) {
            if(actual>ceiling) throw invalid(field+"超过批准标准，上限 "+FinanceReview.yuan(ceiling)+" 元");
        }
    }
    record Net(long offset,long supplement,long refund) {
        static Net of(long paid,long cost) { return new Net(Math.min(paid,cost),Math.max(cost-paid,0),Math.max(paid-cost,0)); }
    }
}
