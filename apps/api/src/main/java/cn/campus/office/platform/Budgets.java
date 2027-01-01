package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import static cn.campus.office.platform.OfficeError.*;

/** Period + committed exposure from nexus-ai-kuaiji operations/meter.py, in integer fen. */
final class Budgets {
    static final long MAX=999_999_999_999L;
    static int year(Instant at) { return at.atZone(ZoneId.of("Asia/Shanghai")).getYear(); }
    static int currentYear() { return year(Instant.now()); }
    static String code(String value) {
        if(!value.matches("[A-Z0-9][A-Z0-9_-]{1,31}")) throw invalid("请核对项目编码，使用 2 至 32 位大写英文字母或数字，可包含短横线和下划线");
        return value;
    }
    static long number(Fields fields,String key,long min,long max) {
        Object value=fields.data().get(key);
        if(value instanceof Integer || value instanceof Long) {
            long n=((Number)value).longValue();
            if(n>=min && n<=max) return n;
        }
        throw invalid("请核对年度、版本及预警比例，金额须为范围内的整数分");
    }
    @SuppressWarnings("unchecked")
    static Fields fields(Object row,String... keys) {
        if(!(row instanceof Map<?,?>)) throw invalid("请检查预算明细");
        return new Fields((Map<String,Object>)row).only(keys);
    }
    record Choice(int year,int version,String projectCode) {
        static Choice parse(Map<String,Object> body) {
            if(Collections.disjoint(body.keySet(),Set.of("budgetYear","budgetVersion","projectCode"))) return null;
            var f=new Fields(body);
            return new Choice((int)number(f,"budgetYear",1000,9999),(int)number(f,"budgetVersion",1,Integer.MAX_VALUE),
                code(f.text("projectCode",32)));
        }
    }
    record Balance(long limitCents,long heldCents,long spentCents,long availableCents,String status) {
        static Balance of(long limit,long held,long spent,int percent) {
            long used=held+spent;
            if(held<0 || spent<0 || used>limit) throw conflict("预算不能低于已用和占用金额之和");
            return new Balance(limit,held,spent,limit-used,used==limit?"exhausted":used*100>=limit*percent?"warning":"normal");
        }
        boolean reserve(long amount,int percent,String scope) {
            if(amount<=0 || amount>availableCents) throw conflict(scope+"可用额度不足，已拦截报账，请核对金额或联系财务");
            return (heldCents+spentCents+amount)*100>=limitCents*percent;
        }
    }
    record Project(String code,String name,Balance balance) {}
    record Unit(long unitId,String unitName,Balance balance,List<Project> projects) {
        Project project(String code) {
            return projects.stream().filter(p->p.code.equals(code)).findFirst()
                .orElseThrow(()->conflict("请选择本部门有效的经费项目"));
        }
    }
    record Department(long unitId,String unitName) {}
    record Edition(int version,String reason,String actor,String createdAt,long limitCents,int warningPercent) {}
    record Overview(int year,int currentYear,int version,int warningPercent,boolean required,Balance balance,
                    List<Unit> units,List<Department> directory,List<Edition> history,List<Integer> years) {}
    record Options(int year,int version,boolean required,long unitId,String unitName,int warningPercent,List<Project> projects) {}
    record Funding(int year,int version,String projectCode,String projectName,String state,long amountCents,
                   long availableAfterCents,boolean warning,String heldAt,String settledAt) {}
    record Event(long id,int year,long unitId,String unitName,String projectCode,String projectName,String claimNo,
                 int revision,String kind,long amountCents,long availableAfterCents,String actor,String createdAt,boolean warning) {}
    record Movement(String month,long hold,long release,long spend,long entries) {}
    record Ledger(int page,long total,int size,List<Event> rows,List<Movement> monthly) {}

    record Allocation(String code,String name,long limit) {}
    record DepartmentPlan(long id,long limit,List<Allocation> projects) {}
    record Plan(int year,int baseVersion,long limit,int percent,String reason,List<DepartmentPlan> units) {
        static Plan parse(Map<String,Object> body,int currentYear) {
            var f=new Fields(body).only("year","baseVersion","limitCents","warningPercent","reason","units");
            int year=(int)number(f,"year",currentYear,currentYear+5);
            int version=(int)number(f,"baseVersion",0,Integer.MAX_VALUE-1);
            long limit=number(f,"limitCents",1,MAX);
            int percent=(int)number(f,"warningPercent",1,100);
            var ids=new HashSet<Long>();
            var codes=new HashSet<String>();
            var units=new ArrayList<DepartmentPlan>();
            long allocated=0;
            for(var item:f.list("units",200)) {
                var u=fields(item,"unitId","limitCents","projects");
                long id=u.id("unitId"), cap=number(u,"limitCents",0,MAX);
                if(!ids.add(id)) throw invalid("部门不能重复分配");
                var projects=new ArrayList<Allocation>();
                long assigned=0;
                for(var raw:u.list("projects",100)) {
                    var p=fields(raw,"code","name","limitCents");
                    String key=code(p.text("code",32));
                    if(!codes.add(key)) throw invalid("本年度项目编码不能重复");
                    long funds=number(p,"limitCents",0,MAX);
                    projects.add(new Allocation(key,p.text("name",64),funds));
                    assigned+=funds;
                }
                if(assigned>cap) throw conflict("项目额度合计超过部门额度");
                units.add(new DepartmentPlan(id,cap,projects));
                allocated+=cap;
            }
            if(allocated>limit) throw conflict("部门额度合计超过年度预算");
            return new Plan(year,version,limit,percent,f.text("reason",500),units);
        }
        void check(Overview current) {
            if(baseVersion!=current.version) throw conflict("预算已更新，请刷新后重新编制");
            var departments=new HashSet<Long>();
            current.directory.forEach(d->departments.add(d.unitId));
            var next=new HashMap<Long,Map<String,Long>>();
            for(var unit:units) {
                if(!departments.contains(unit.id)) throw invalid("请选择本校已有部门");
                var limits=new HashMap<String,Long>();
                unit.projects.forEach(p->limits.put(p.code,p.limit));
                next.put(unit.id,limits);
            }
            for(var unit:current.units) {
                for(var p:unit.projects) {
                    Long cap=next.getOrDefault(unit.unitId,Map.of()).get(p.code);
                    if(cap==null) throw conflict("已发布的项目须保留在原部门，可将未使用项目额度调为零");
                    if(cap<p.balance.heldCents+p.balance.spentCents) throw conflict(p.code+" 额度不能低于已用和占用金额之和");
                }
            }
        }
    }
}
