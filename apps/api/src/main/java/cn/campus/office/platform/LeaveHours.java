package cn.campus.office.platform;

import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import cn.campus.office.platform.LeaveFlow.Interval;
import static cn.campus.office.platform.OfficeError.invalid;

/** All business times are Beijing local minutes. End boundaries are exclusive. */
final class LeaveHours {
    static final List<String> KINDS=List.of("事假","病假","其他","年假","调休");
    static String kind(Fields f) {
        var name=f.text("kind",8);
        if(!KINDS.contains(name)) throw invalid("请选择有效假别");
        return name;
    }
    record Rule(String kind,Integer limitMinutes,Integer proofMinutes,Integer leaderMinutes,Integer principalMinutes) {
        boolean proof(int m) { return proofMinutes!=null && m>=proofMinutes; }
        List<Integer> stages(int m) {
            if(principalMinutes!=null && m>=principalMinutes) return List.of(1,3,4);
            if(leaderMinutes!=null && m>=leaderMinutes) return List.of(1,3);
            return List.of(1);
        }
        boolean enforced() { return limitMinutes!=null || leaderMinutes!=null || proofMinutes!=null; }
    }
    record Slice(LocalDate date,int minutes) {}
    record Calculation(List<Slice> slices,int skippedDays) {
        int minutes() { return slices.stream().mapToInt(Slice::minutes).sum(); }
        int minutes(int year) { return slices.stream().filter(d->d.date.getYear()==year).mapToInt(Slice::minutes).sum(); }
    }
    static int workOn(LocalDate date,LocalDateTime start,LocalDateTime end) {
        if(date.isBefore(start.toLocalDate()) || date.isAfter(end.toLocalDate())) return 0;
        int from=date.equals(start.toLocalDate())?start.toLocalTime().toSecondOfDay()/60:0;
        int to=date.equals(end.toLocalDate())?end.toLocalTime().toSecondOfDay()/60:1440;
        return Math.max(0,Math.min(to,720)-Math.max(from,480))+Math.max(0,Math.min(to,1080)-Math.max(from,840));
    }
    static Calculation calculate(Interval input,Map<LocalDate,Boolean> overrides) {
        int skipped=0;
        List<Slice> slices=new ArrayList<>();
        for(var day=input.start().toLocalDate();day.atStartOfDay().isBefore(input.end());day=day.plusDays(1)) {
            if(!overrides.getOrDefault(day,day.getDayOfWeek().getValue()<=5)) { skipped++; continue; }
            int minutes=workOn(day,input.start(),input.end());
            if(minutes>0) slices.add(new Slice(day,minutes));
        }
        return new Calculation(slices,skipped);
    }
    // Pre-migration rows have no school calendar. Never apply later policy changes to them.
    static int legacy(LocalDateTime start,LocalDateTime end) {
        if(!start.isBefore(end)) return 0;
        long days=ChronoUnit.DAYS.between(start.toLocalDate(),end.toLocalDate());
        if(days<8) return calculate(new Interval(start,end),Map.of()).minutes();
        long weeks=(days-1)/7;
        return Math.toIntExact(weeks*2400)+calculate(new Interval(start,end.minusWeeks(weeks)),Map.of()).minutes();
    }
}
