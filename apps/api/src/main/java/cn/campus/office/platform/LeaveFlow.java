package cn.campus.office.platform;

import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import static cn.campus.office.platform.OfficeError.*;

record LeaveFlow(String state, Interval period, LocalDateTime actual, boolean reportReturned) {
    static LocalDateTime now() {
        return LocalDateTime.now(ZoneId.of("Asia/Shanghai")).truncatedTo(ChronoUnit.MINUTES);
    }
    static LocalDateTime time(String value) {
        if(value!=null && value.matches("20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}")) {
            try { return LocalDateTime.parse(value); }
            catch(DateTimeException ignored) { /* reject invalid dates, including 24:00 */ }
        }
        throw invalid("请填写 2000 至 2099 年有效的北京时间，精确到分钟");
    }
    static String text(LocalDateTime date) { return date==null?null:date.toString(); }
    record Interval(LocalDateTime start,LocalDateTime end) {
        Interval {
            if(!start.isBefore(end)) throw invalid("结束时间须晚于开始时间");
        }
        static Interval parse(Fields f) {
            return new Interval(time(f.text("start",16)),time(f.text("end",16)));
        }
        long minutes() { return ChronoUnit.MINUTES.between(start,end); }
        boolean intersects(LocalDateTime from,LocalDateTime to) {
            return start.isBefore(to) && end.isAfter(from);
        }
    }
    record Form(String kind,Interval period,String reason,boolean acknowledge) {
        static Form parse(Fields f) {
            var kind=f.text("kind",8);
            if(!Set.of("事假","病假","其他").contains(kind)) throw invalid("请选择有效假别");
            return new Form(kind,Interval.parse(f),f.text("reason",500),
                f.data().containsKey("acknowledge") && f.flag("acknowledge"));
        }
    }
    // The original interval remains reserved until the department confirms the return.
    LocalDateTime effectiveEnd() {
        return "closed".equals(state) && actual.isBefore(period.end)?actual:period.end;
    }
    List<String> actions(boolean mine,LocalDateTime now) {
        if(mine) return switch(state) {
            case "pending" -> List.of("withdraw");
            case "returned" -> List.of("resubmit","withdraw");
            case "approved" -> now.isAfter(period.start)?List.of("report"):List.of();
            default -> List.of();
        };
        return switch(state) {
            case "pending" -> List.of("approve","return");
            case "closing" -> List.of("confirm","sendBack");
            default -> List.of();
        };
    }
    boolean todo(boolean mine,LocalDateTime now) {
        if(!mine) return "pending".equals(state) || "closing".equals(state);
        return "returned".equals(state) || ("approved".equals(state) && (reportReturned || !now.isBefore(period.end)));
    }
    LeaveFlow apply(boolean mine,String action,LocalDateTime now,Interval replacement,LocalDateTime back) {
        if(!actions(mine,now).contains(action)) throw forbidden();
        return switch(action) {
            case "approve" -> new LeaveFlow("approved",period,null,false);
            case "return" -> new LeaveFlow("returned",period,null,false);
            case "resubmit" -> new LeaveFlow("pending",Objects.requireNonNull(replacement),null,false);
            case "withdraw" -> new LeaveFlow("withdrawn",period,null,false);
            case "report" -> {
                if(back==null || !back.isAfter(period.start) || back.isAfter(now))
                    throw invalid("实际返岗时间须晚于请假开始时间且不能晚于当前时间");
                yield new LeaveFlow("closing",period,back,false);
            }
            case "sendBack" -> new LeaveFlow("approved",period,null,true);
            case "confirm" -> new LeaveFlow("closed",period,actual,false);
            default -> throw invalid("请核对请假操作");
        };
    }

    // A stable virtual id per leave and date cannot collide with a mutable campus_schedule id.
    List<Schedule> calendar(long id,long version,String kind,String updated,Schedule.Range range) {
        if(!Set.of("approved","closing","closed").contains(state)) return List.of();
        var result=new ArrayList<Schedule>();
        var first=period.start.toLocalDate();
        var last=effectiveEnd();
        var title=kind+" · "+switch(state) {
            case "closed" -> "已销假";
            case "closing" -> "销假待确认";
            default -> "已批准";
        };
        for(var day=first.isBefore(range.from())?range.from():first;
                !day.isAfter(range.to()) && day.atStartOfDay().isBefore(last);day=day.plusDays(1)) {
            var start=first.equals(day)?period.start.toLocalTime().toString():"00:00";
            var end=last.toLocalDate().equals(day)?last.toLocalTime().toString():"24:00";
            long virtualId=-(id*100000+day.toEpochDay());
            result.add(new Schedule(virtualId,version,day.toString(),start,end,title,"","",false,
                "closed".equals(state)?"done":"open",updated,id));
        }
        return result;
    }
}
