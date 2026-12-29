package cn.campus.office.platform;

import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.Map;
import java.util.Set;
import static cn.campus.office.platform.OfficeError.*;

/** A personal calendar entry. A time slot has no effect on venue availability. */
record Schedule(long id,long version,String date,String start,String end,String title,String place,String note,
                boolean inTodo,String state,String updatedAt,Long leaveId) {
    static LocalDate day(String value) {
        if(value!=null && value.matches("20[0-9]{2}-[0-9]{2}-[0-9]{2}")) {
            try { return LocalDate.parse(value); }
            catch(DateTimeException ignored) { /* invalid calendar date */ }
        }
        throw invalid("请填写 2000 至 2099 年之间的有效日期");
    }
    record Range(LocalDate from,LocalDate to) {
        static Range parse(String first,String last) {
            var from=day(first);
            var to=day(last);
            if(to.isBefore(from) || to.isAfter(from.plusDays(61)))
                throw invalid("结束日期不能早于开始日期，每次最多查询 62 天");
            return new Range(from,to);
        }
    }

    record Input(String date,String start,String end,String title,String place,String note,boolean inTodo) {
        private static String requiredString(Fields f,String key) {
            if(f.data().get(key) instanceof String value) return value;
            throw invalid("请完整填写日程字段");
        }
        private static String time(Fields f,String key) {
            String value=requiredString(f,key);
            if(!value.matches("([01][0-9]|2[0-3]):[0-5][0-9]")) throw invalid("时间请使用 24 小时制 HH:mm");
            return value;
        }
        private static String optionalText(Fields f,String key,int max) {
            requiredString(f,key);
            return f.text(key,max,false);
        }
        private static Input read(Fields f) {
            var date=day(requiredString(f,"date"));
            String start=time(f,"start"),end=time(f,"end");
            if(!LocalTime.parse(start).isBefore(LocalTime.parse(end))) throw invalid("结束时间必须晚于开始时间");
            return new Input(date.toString(),start,end,f.text("title",80),optionalText(f,"place",100),
                optionalText(f,"note",500),f.flag("inTodo"));
        }
    }

    record Create(String requestId,Input input) {
        static Create parse(Map<String,Object> body) {
            var f=new Fields(body).only("requestId","date","start","end","title","place","note","inTodo");
            if(!(body.get("requestId") instanceof String key) || !key.matches("[A-Za-z0-9_-]{12,64}"))
                throw invalid("请核对日程请求号");
            return new Create(key,Input.read(f));
        }
    }
    record Edit(long version,Input input) {
        static Edit parse(Map<String,Object> body) {
            var f=new Fields(body).only("version","date","start","end","title","place","note","inTodo");
            return new Edit(f.id("version"),Input.read(f));
        }
    }
    record Change(long version,String state) {
        static Change parse(Map<String,Object> body) {
            var f=new Fields(body).only("version","state");
            if(!(body.get("state") instanceof String state) || !Set.of("open","done","cancelled").contains(state))
                throw invalid("请选择有效的日程状态");
            return new Change(f.id("version"),state);
        }
    }
    void checkVersion(long expected) {
        if(version!=expected || state.equals("cancelled")) throw conflict("日程已变更或已取消，请刷新后再操作");
    }
    void checkEdit(Edit edit) {
        checkVersion(edit.version);
        if(!state.equals("open")) throw conflict("请先重新打开已完成的日程，再进行修改");
    }
    void checkChange(Change change) {
        checkVersion(change.version);
        if(state.equals(change.state)) throw conflict("日程已是该状态，请刷新后再操作");
    }
}
