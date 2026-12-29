package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

final class VenueRules {
    static boolean admin(Account a) {
        return a.enabled() && (a.has("administrator") || a.has("super_admin")) && !a.repairWorker();
    }
    static void reader(Account a) {
        if(!admin(a) && !AnnouncementRules.eligible(a)) throw forbidden();
    }
    static int count(Fields f,String name) {
        long n=f.id(name);
        if(n>10000) throw invalid("人数或容量应在 1 至 10000 之间");
        return (int)n;
    }
    static String note(Fields f,int limit) {
        if(!(f.data().get("note") instanceof String)) throw invalid("请核对备注格式");
        return f.text("note",limit,false);
    }
    private static String clock(Fields f,String key) {
        String t=f.text(key,5);
        if(key.equals("end") && t.equals("24:00")) return t;
        if(!t.matches("([01][0-9]|2[0-3]):[0-5][0-9]")) throw invalid("开放时间请使用 24 小时制 HH:mm");
        return t;
    }
    record Hours(List<Integer> days,String start,String end) {
        @SuppressWarnings("unchecked")
        static Hours parse(Object value) {
            if(!(value instanceof Map<?,?> data)) throw invalid("请检查开放时段");
            var f=new Fields((Map<String,Object>)data).only("days","start","end");
            var days=new TreeSet<Integer>();
            for(var item:f.list("days",7)) {
                long day=Fields.positive(item);
                if(day>7 || !days.add((int)day)) throw invalid("请选择有效且不重复的星期");
            }
            var start=clock(f,"start");
            var end=clock(f,"end");
            if(start.compareTo(end)>=0) throw invalid("开放结束须晚于开始，跨午夜请拆为两段");
            return new Hours(List.copyOf(days),start,end);
        }
    }
    record Venue(long id,long version,String name,String location,int capacity,String note,boolean enabled,List<Hours> hours) {
        static Venue parse(Fields f,long id) {
            var ranges=f.list("hours",28).stream().map(Hours::parse).toList();
            var result=new Venue(id,id==0?1:f.id("version"),f.text("name",60),f.text("location",100),
                count(f,"capacity"),VenueRules.note(f,500),f.flag("enabled"),ranges);
            for(int d=1;d<=7;d++) result.open(d);
            return result;
        }
        String meetingPlace() {
            var value=name+" · "+location;
            return value.codePointCount(0,value.length())<=120?value:name;
        }
        List<Period> open(int day) {
            var parts=hours.stream().filter(h->h.days.contains(day)).sorted(Comparator.comparing(Hours::start)).toList();
            var merged=new ArrayList<Period>();
            for(var h:parts) {
                if(!merged.isEmpty()) {
                    var prior=merged.getLast();
                    int cmp=h.start.compareTo(prior.end);
                    if(cmp<0) throw invalid("同一天的开放时段不能重叠");
                    if(cmp==0) {
                        merged.set(merged.size()-1,new Period(prior.start,h.end));
                        continue;
                    }
                }
                merged.add(new Period(h.start,h.end));
            }
            return merged;
        }
        boolean covers(Slot slot) {
            for(var date=slot.start.toLocalDate();date.atStartOfDay().isBefore(slot.end);date=date.plusDays(1)) {
                var need=clip(date,slot.start,slot.end);
                if(open(date.getDayOfWeek().getValue()).stream().noneMatch(p->
                    p.start.compareTo(need.start)<=0 && p.end.compareTo(need.end)>=0)) return false;
            }
            return true;
        }
    }
    record Slot(long venueId,LocalDateTime start,LocalDateTime end,int people) {
        Slot {
            if(!end.isAfter(start) || end.isAfter(start.plusDays(7))) throw invalid("结束须晚于开始，单次使用不能超过 7 天");
        }
        static Slot parse(Fields f) {
            return new Slot(f.id("venueId"),LeaveFlow.time(f.text("start",16)),LeaveFlow.time(f.text("end",16)),count(f,"people"));
        }
        String issue(Venue venue,LocalDateTime now) {
            if(!venue.enabled) return "此场馆已停用";
            if(start.isBefore(now)) return "开始时间不能早于当前时间";
            if(people>venue.capacity) return "超过场馆容量，最多容纳 "+venue.capacity+" 人";
            if(!venue.covers(this)) return "预约时段未完全在场馆开放时间内";
            return "";
        }
    }
    record Period(String start,String end) {}
    static Period clip(LocalDate d,LocalDateTime start,LocalDateTime end) {
        return new Period(start.isBefore(d.atStartOfDay())?"00:00":start.toLocalTime().toString(),
            end.isBefore(d.plusDays(1).atStartOfDay())?end.toLocalTime().toString():"24:00");
    }
    // All times are zero-padded minutes. Busy intervals arrive sorted and clipped to this day.
    static List<Period> subtract(List<Period> open,List<Period> busy,String from) {
        var result=new ArrayList<Period>();
        for(var range:open) {
            String cursor=from.compareTo(range.start)>0?from:range.start;
            for(var used:busy) {
                if(used.start.compareTo(range.end)>=0 || cursor.compareTo(range.end)>=0) break;
                if(used.end.compareTo(cursor)<=0) continue;
                if(cursor.compareTo(used.start)<0) result.add(new Period(cursor,used.start));
                cursor=used.end;
            }
            if(cursor.compareTo(range.end)<0) result.add(new Period(cursor,range.end));
        }
        return result;
    }
    static String state(String saved,Slot s,LocalDateTime now) {
        if(saved.equals("approved") && !now.isBefore(s.end)) return "completed";
        if((saved.equals("pending") || saved.equals("returned")) && s.start.isBefore(now)) return "expired";
        return saved;
    }
    static List<String> actions(String state,boolean manager,boolean mine,boolean linked,LocalDateTime start,LocalDateTime at) {
        if(!manager && !mine) return List.of();
        return switch(state) {
            case "pending" -> manager && !mine ? List.of("approve","return","cancel"):List.of("cancel");
            case "returned" -> mine ? List.of("resubmit","cancel"):List.of();
            case "approved" -> linked && (!manager || !at.isBefore(start))?List.of():List.of("cancel");
            default -> List.of();
        };
    }
}
