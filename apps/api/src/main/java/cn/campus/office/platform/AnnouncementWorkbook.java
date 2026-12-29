package cn.campus.office.platform;

import java.time.Instant;
import java.util.List;
import cn.campus.office.platform.VoucherWorkbook.Sheet;
import static cn.campus.office.platform.LedgerWorkbook.localTime;

final class AnnouncementWorkbook {
    private static String time(String at) { return at==null?"":localTime(at); }

    static byte[] export(AnnouncementService.SentDetail detail,boolean pending) {
        var a=detail.row();
        String scope=pending?"未回执名单":"全部收件人";
        var summary=new Sheet("回执汇总",new int[]{20,35,20,35});
        summary.add("行政通知  /  回执汇总");
        summary.add("通知标题",a.title());
        summary.add("通知编号",a.no(),"回执截止",a.due());
        summary.add("发布部门",a.unitName(),"发布人",a.publisher());
        summary.add("发布时间",time(a.createdAt()),"导出时间",time(Instant.now().toString()));
        summary.add("全体收件人统计  ·  时间均为北京时间");
        summary.add("接收人数",a.total(),"催办批次",a.remindCount());
        summary.add("已读人数",a.readCount(),"未读人数",a.total()-a.readCount());
        summary.add("已回执人数",a.ackCount(),"未回执人数",a.total()-a.ackCount());
        summary.add("导出范围",scope,"明细人数",pending?a.total()-a.ackCount():a.total());
        summary.add("统计说明","已读含已回执人员。催办不重置首次阅读时间。部门与姓名按发布时记录。");
        var items=new Sheet(scope,"序号","部门","姓名","阅读状态","首次阅读时间","回执状态","回执时间","催办次数","上次催办时间","当前可送达");
        int index=0;
        for(var p:detail.recipients()) {
            if(pending && p.ackAt()!=null) continue;
            items.add(++index,p.unitName(),p.name(),p.readAt()==null?"未读":"已读",time(p.readAt()),
                p.ackAt()==null?"未回执":"已回执",time(p.ackAt()),p.remindCount(),time(p.lastRemindAt()),p.available()?"是":"否");
        }
        return VoucherWorkbook.pack(List.of(summary,items),"行政通知");
    }
}
