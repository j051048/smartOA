package cn.campus.office.platform;

import java.time.*;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.Map;
import static cn.campus.office.platform.AnnouncementRules.*;
import static cn.campus.office.platform.OfficeError.*;

record MeetingWindow(LocalDateTime start,LocalDateTime end,LocalDateTime opens,LocalDateTime closes) {
    private static final DateTimeFormatter SECONDS=DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss");
    static LocalDateTime now() { return LocalDateTime.now(ZONE).truncatedTo(ChronoUnit.SECONDS); }
    static String stamp(LocalDateTime t) { return t==null?null:SECONDS.format(t); }

    MeetingWindow {
        if(opens.isAfter(start) || !start.isBefore(closes) || closes.isAfter(end))
            throw invalid("签到开始不能晚于开会时间，签到截止须晚于开会时间且不晚于散会时间");
    }
    String phase(LocalDateTime at) {
        return at.isBefore(opens)?"upcoming":at.isBefore(closes)?"open":"closed";
    }
    String status(LocalDateTime signedAt,LocalDateTime at) {
        if(signedAt==null) return at.isBefore(closes)?"pending":"absent";
        return signedAt.isBefore(start.plusMinutes(1))?"present":"late";
    }
    void requireOpen(LocalDateTime at) {
        if(at.isBefore(opens)) throw conflict("签到尚未开始，请在规定时段内扫码");
        if(!at.isBefore(closes)) throw conflict("签到已截止");
    }
    LocalDateTime expires(LocalDateTime issued) {
        requireOpen(issued);
        var expires=issued.plusSeconds(90);
        return expires.isBefore(closes)?expires:closes;
    }
    static String prefix(long id) { return "campus-meeting:v1:"+id+":"; }
    static String scan(long id,Map<String,Object> body) {
        var code=new Fields(body).only("code").text("code",96);
        if(!code.matches("campus-meeting:v1:[1-9][0-9]{0,18}:[A-Za-z0-9_-]{43}")) throw invalid("请扫描会议签到二维码");
        if(!code.startsWith(prefix(id))) throw invalid("二维码与当前会议不符");
        return code;
    }

    record Create(String requestId,String title,String place,String note,MeetingWindow window,Selection roster) {
        static Create parse(Map<String,Object> body) {
            var f=new Fields(body).only("requestId","title","place","note","start","end","opens","closes",
                "unitIds","userIds","recipientIds");
            if(!(f.data().get("note") instanceof String)) throw invalid("请核对会议说明");
            var times=new MeetingWindow(LeaveFlow.time(f.text("start",16)),LeaveFlow.time(f.text("end",16)),
                LeaveFlow.time(f.text("opens",16)),LeaveFlow.time(f.text("closes",16)));
            return new Create(AnnouncementRules.requestId(f),f.text("title",100),f.text("place",120),
                f.text("note",2000,false),times,Selection.parse(f));
        }
    }
}
