package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import static cn.campus.office.platform.OfficeError.*;

final class MinuteRules {
    record Item(String title,long assigneeId,LocalDate due) {
        @SuppressWarnings("unchecked")
        static Item parse(Object data) {
            if(!(data instanceof Map<?,?> map)) throw invalid("请逐项填写纪要任务");
            var f=new Fields((Map<String,Object>)map).only("title","assigneeId","due");
            return new Item(f.text("title",200),f.id("assigneeId"),Schedule.day(f.text("due",10)));
        }
    }
    record Batch(String requestId,String body,List<Long> files,List<Item> tasks) {
        static Batch parse(Map<String,Object> input,boolean publish) {
            var f=new Fields(input);
            if(publish) f.only("requestId","body","attachmentIds","tasks");
            else f.only("requestId","tasks");
            if(!(input.get("tasks") instanceof List<?> list) || list.size()>30 || (!publish && list.isEmpty()))
                throw invalid("每批最多 30 项，追加时请至少填写一项");
            var tasks=list.stream().map(Item::parse).toList();
            if(new HashSet<>(tasks).size()!=tasks.size()) throw invalid("同一批次请勿重复分派相同事项");
            return new Batch(AnnouncementRules.requestId(f),publish?f.text("body",5000):null,OfficeFiles.ids(input),tasks);
        }
    }
    record Decision(String requestId,long version,String action,String note,List<Long> files,Long assigneeId,LocalDate due) {
        static Decision parse(Map<String,Object> input) {
            var f=new Fields(input);
            String action=f.text("action",12);
            switch(action) {
                case "feedback" -> f.only("requestId","version","action","note","attachmentIds");
                case "remind","return","accept" -> f.only("requestId","version","action","note");
                case "reassign" -> f.only("requestId","version","action","note","due","assigneeId");
                default -> throw invalid("不支持此办理操作");
            }
            boolean reassign=action.equals("reassign");
            var note=f.text("note",1000,reassign || action.equals("feedback") || action.equals("return"));
            return new Decision(AnnouncementRules.requestId(f),f.id("version"),action,note,OfficeFiles.ids(input),
                reassign?f.id("assigneeId"):null,reassign?Schedule.day(f.text("due",10)):null);
        }
    }
    static boolean waiting(String state) { return state.equals("pending") || state.equals("returned"); }
    static List<String> actions(boolean mine,String state,boolean available,boolean remindedToday) {
        if(!waiting(state))
            return !mine && state.equals("submitted")?List.of("accept","return"):List.of();
        if(mine) return List.of("feedback");
        return available && !remindedToday?List.of("remind","reassign"):List.of("reassign");
    }
    static boolean todo(boolean mine,String state,boolean available,boolean overdue) {
        if(mine) return waiting(state);
        return state.equals("submitted") || (waiting(state) && (!available || overdue));
    }
}
