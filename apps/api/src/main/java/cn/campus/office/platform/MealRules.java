package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import static cn.campus.office.platform.OfficeError.*;

record MealRules(LocalDate day,String meal,String state) {
    static LocalDateTime now() { return LocalDateTime.now(AnnouncementRules.ZONE); }
    static LocalTime ends(String meal) {
        return switch(meal) {
            case "breakfast" -> LocalTime.of(8,0);
            case "lunch" -> LocalTime.of(12,30);
            case "dinner" -> LocalTime.of(18,30);
            default -> throw invalid("请选择早餐、午餐或晚餐");
        };
    }
    boolean planned(LocalDate today) { return state.equals("scheduled") && !day.isBefore(today); }
    boolean today(LocalDate today) { return state.equals("scheduled") && day.equals(today); }
    boolean late(LocalDateTime now) { return state.equals("scheduled") && !now.isBefore(day.atTime(ends(meal))); }
    String status(LocalDate today) { return state.equals("scheduled") && day.isBefore(today)?"missed":state; }

    record Plan(String request,long hall,long user,LocalDate day,String meal,String post) {
        static Plan parse(Map<String,Object> data,LocalDate today) {
            var f=new Fields(data).only("requestId","hallId","userId","meal","date","post");
            String meal=f.text("meal",12);
            ends(meal);
            LocalDate day=Schedule.day(f.text("date",10));
            if(day.isBefore(today) || day.isAfter(today.plusDays(365))) throw invalid("请在今日起 365 天内排班");
            String post=data.containsKey("post")?f.text("post",12):"";
            if(!Set.of("","leader","teacher","staff").contains(post)) throw invalid("请选择有效陪餐岗位");
            return new Plan(AnnouncementRules.requestId(f),f.id("hallId"),f.id("userId"),day,meal,post);
        }
    }
    record Report(String note,boolean abnormal,List<Long> photos) {
        static Report parse(Fields f) {
            f.only("version","abnormal","note","attachmentIds");
            return new Report(f.text("note",500),f.flag("abnormal"),FoodFlow.photos(f,true));
        }
    }
}
