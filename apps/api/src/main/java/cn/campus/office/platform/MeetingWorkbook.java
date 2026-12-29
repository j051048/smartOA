package cn.campus.office.platform;

import java.util.*;
import cn.campus.office.platform.VoucherWorkbook.Sheet;

final class MeetingWorkbook {
    private static final Map<String,String> STATUS=Map.of(
        "pending","待签到","present","准时","late","迟到","absent","缺席");
    private static String time(String iso) { return iso==null?"":iso.replace('T',' '); }

    static byte[] export(MeetingService.HostedDetail detail) {
        var r=detail.row();
        var m=r.base();
        var summary=new Sheet("出勤汇总",new int[]{21,35,21,35});
        summary.add("会议签到  /  出勤汇总");
        summary.add("会议主题",m.title());
        summary.add("会议地点",m.place());
        summary.add("会议编号",m.no(),"导出时间",time(m.now()));
        summary.add("发布部门",m.unitName(),"发布人",m.publisher());
        summary.add("会议开始",time(m.start()),"会议结束",time(m.end()));
        summary.add("签到开始",time(m.opens()),"签到截止",time(m.closes()));
        summary.add("出勤统计  ·  时间均为北京时间");
        summary.add("应到",r.total(),"实到",r.present()+r.late());
        summary.add("准时",r.present(),"迟到",r.late());
        summary.add("待签到",r.pending(),"缺席",r.absent());
        summary.add("统计口径","会议开始当分钟内签到计为准时，下一分钟起计为迟到。签到截止后未签到者计为缺席。");
        var people=new Sheet("签到明细","序号","部门","姓名","出勤状态","签到时间（北京时间）");
        int index=0;
        for(var p:detail.attendees()) people.add(++index,p.unitName(),p.name(),STATUS.get(p.status()),time(p.signedAt()));
        return VoucherWorkbook.pack(List.of(summary,people),"会议签到");
    }
}
