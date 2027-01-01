package cn.campus.office.platform;

import java.time.LocalDate;
import java.util.*;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

/** The ordered pools are part of the request fingerprint; weekday and meal selections are sets. */
record MealRotation(String request,long hall,LocalDate start,LocalDate end,List<Integer> weekdays,List<String> meals,
                    int leaders,int teachers,List<Long> leaderIds,List<Long> teacherIds) {
    record Slot(LocalDate date,String meal) {}
    record Assignment(Slot slot,String post,long user) {}
    record Result(int services,int created,int vacancies) {}
    record Batch(List<Assignment> assignments,Result result) {}
    record Counts(int leaders,int teachers) {
        Counts add(String post) {
            return new Counts(leaders+("leader".equals(post)?1:0),teachers+("teacher".equals(post)?1:0));
        }
    }
    static boolean leader(Account a) { return a.has("school_leader") || a.has("supervising_leader"); }

    static String post(Account a,String requested) {
        MealDuties.member(a);
        String value=requested.isEmpty()?(a.has("teacher")?"teacher":leader(a)?"leader":"staff"):requested;
        if(!switch(value) {
            case "leader" -> leader(a);
            case "teacher" -> a.has("teacher");
            case "staff" -> true;
            default -> false;
        }) throw invalid("该人员不具备所选陪餐岗位资格");
        return value;
    }

    private static int count(Fields f,String name,int min) {
        if(f.data().get(name) instanceof Integer n && n>=min && n<=5) return n;
        throw invalid("每餐须安排 1 至 5 名学校负责人和 0 至 5 名轮值教师");
    }
    private static List<Long> pool(Fields f,String name) {
        if(!(f.data().get(name) instanceof List<?> list) || list.size()>100) throw invalid("每组限 100 名轮值人员");
        var ids=list.stream().map(Fields::positive).toList();
        if(new HashSet<>(ids).size()!=ids.size()) throw invalid("轮值名单不可重复");
        return ids;
    }
    static MealRotation parse(Map<String,Object> body,LocalDate today) {
        var f=new Fields(body).only("requestId","hallId","start","end","weekdays","meals","leaders","teachers","leaderIds","teacherIds");
        var start=Schedule.day(f.text("start",10));
        var end=Schedule.day(f.text("end",10));
        if(start.isBefore(today) || end.isBefore(start) || end.isAfter(start.plusDays(30)) || end.isAfter(today.plusDays(365)))
            throw invalid("请在今天起 365 天内选择最多连续 31 天");
        var weekdays=new TreeSet<Integer>();
        for(var value:f.list("weekdays",7)) {
            long n=Fields.positive(value);
            if(n>7 || !weekdays.add((int)n)) throw invalid("请核对开餐星期");
        }
        var meals=new TreeSet<String>(Comparator.comparing(MealRules::ends));
        for(var value:f.list("meals",3)) {
            if(!(value instanceof String meal) || !meals.add(meal)) throw invalid("请核对开餐餐次");
        }
        var leaders=pool(f,"leaderIds");
        var teachers=pool(f,"teacherIds");
        if(!Collections.disjoint(leaders,teachers)) throw invalid("两组轮值名单不能重复");
        var plan=new MealRotation(AnnouncementRules.requestId(f),f.id("hallId"),start,end,List.copyOf(weekdays),
            List.copyOf(meals),count(f,"leaders",1),count(f,"teachers",0),leaders,teachers);
        if(plan.teachers==0 && !teachers.isEmpty()) throw invalid("教师人数为零时请清空教师轮值名单");
        if(plan.slots().isEmpty()) throw invalid("日期范围内没有选中的开餐日");
        return plan;
    }

    List<Slot> slots() {
        return start.datesUntil(end.plusDays(1)).filter(d->weekdays.contains(d.getDayOfWeek().getValue()))
            .flatMap(d->meals.stream().map(m->new Slot(d,m))).toList();
    }

    /** Examine a pool at most once per slot. Never count a skipped person as covering a vacancy. */
    private static class Queue {
        private final String post;
        private final List<Long> ids;
        private int cursor;
        Queue(String post,List<Long> ids) { this.post=post; this.ids=ids; }
        int fill(int needed,Slot slot,Set<Long> busy,List<Assignment> out) {
            for(int i=0;i<ids.size() && needed>0;i++) {
                long user=ids.get(cursor);
                cursor=(cursor+1)%ids.size();
                if(busy.add(user)) {
                    out.add(new Assignment(slot,post,user));
                    needed--;
                }
            }
            return Math.max(0,needed);
        }
    }
    Batch arrange(Map<Slot,Counts> current,Map<Slot,Set<Long>> unavailable) {
        var leads=new Queue("leader",leaderIds);
        var staff=new Queue("teacher",teacherIds);
        var assignments=new ArrayList<Assignment>();
        int gaps=0;
        var days=slots();
        for(Slot slot:days) {
            var counts=current.getOrDefault(slot,new Counts(0,0));
            var busy=new HashSet<>(unavailable.getOrDefault(slot,Set.of()));
            gaps+=leads.fill(leaders-counts.leaders,slot,busy,assignments);
            gaps+=staff.fill(teachers-counts.teachers,slot,busy,assignments);
        }
        return new Batch(List.copyOf(assignments),new Result(days.size(),assignments.size(),gaps));
    }
}
