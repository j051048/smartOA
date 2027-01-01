package cn.campus.office.platform;

import java.util.*;
import java.util.function.Supplier;

/** A per-request projection, never retained or shared between accounts. The clients still apply their
 * exact localized labels. Only filter on literal terms here so formatted dates, currency, durations,
 * badges and status aliases can never eliminate a matching record. */
final class DeskSearch {
    record Result(Map<String,List<?>> groups) {}
    private static final Set<String> TYPES=Set.of("task","repair","booking","leave","announcement","meeting",
        "followup","food","meal","purchase","travel","claim");
    private static final String LABELS="""
        个人日程 今天 今日日程 已完成 已过期 超时 已逾期 今日 已催办 已提醒 可签到 待补正 计假 天 小时 分钟 截止
        报修 待派单 待接单 现场检查 费用待批 待调价 维修中 已挂起 待验收 已验收 待报账 待转报账 已转报账 已终止
        场馆预约 待审批 已退回 已批准 已取消 已过期 已结束 请假 申请 销假待确认 已销假 待销假 已撤回
        待部门负责人审批 待分管领导审批 待校领导审批 待财务人员审批 待财务审批
        行政通知 已回执 待回执 回执逾期 逾期待回执 我发布的 催办提醒 未读 已读
        会议签到 签到中 待签到 已签到 准时签到 迟到签到 缺席 已截止 会议纪要任务 会议督办 会议待办
        纪要事项 落实反馈 待改派 待落实 待补充 已离岗
        校园食安 食堂安全 食安 待核实 待整改 待复核 已办结 自查正常 问题反馈 食堂自查 已超时 陪餐记录 早餐陪餐
        午餐陪餐 晚餐陪餐 待陪餐 已记录 已转整改 未填报 待补记 待补录 学校负责人 轮值教师 其他陪餐 校领导 需换班
        采购申请 对账 待上传合同 合同待审核 采购执行中 已撤销 已结清 差旅 出差 借款 冲销 待部门审批 待财务审核
        待出纳支付借款 待差旅报账 报账审批中 待出纳补付 待归还余款 待出纳确认收款 待会计入账 已退回申请
        报账 报销 采购报账 维修报账 设备租赁报账 服务报账 差旅报账 待补件 已归档 查看付款进度
        """;
    private final Set<String> requested;
    private final List<String> literals;
    private final Map<String,List<?>> groups=new LinkedHashMap<>();

    DeskSearch(String q,String types) {
        if(q.codePointCount(0,q.length())>100 || types.length()>128) throw OfficeError.invalid("搜索条件过长");
        requested=types.isBlank()?TYPES:new HashSet<>(Arrays.asList(types.split(",",-1)));
        if(!TYPES.containsAll(requested)) throw OfficeError.invalid("请选择搜索范围");
        literals=Arrays.stream(q.trim().toLowerCase(Locale.ROOT).split("(?U)\\s+"))
            .filter(w->!w.isBlank() && !LABELS.contains(w) && !w.endsWith("申请") && !w.endsWith("陪餐"))
            .filter(w->w.matches("[\\p{IsHan}a-z0-9_-]+") && !w.matches("[0-9_-]+")).distinct().toList();
    }
    boolean wantsOptional() { return !Collections.disjoint(requested,Set.of("food","meal","purchase","travel")); }
    List<String> literals() { return literals; }
    void addQueue(Supplier<List<ClaimAccess.DeskClaim>> read) {
        if(!requested.contains("claim")) return;
        // Include all active work when searching by a localized priority or status; preserve the clients'
        // priority comparator and deduplication order when expanding a bounded home preview.
        var rows=read.get();
        groups.put("pending",rows.stream().filter(ClaimAccess.DeskClaim::canDecide)
            .filter(r->literals.isEmpty() || matches(r)).toList());
        groups.put("mine",rows.stream().filter(r->!r.canDecide() && (literals.isEmpty() || matches(r))).toList());
    }
    void add(String key,Supplier<List<?>> read) {
        if(!requested.contains(key))return;
        var rows=read.get();
        groups.put(key,literals.isEmpty()?rows:rows.stream().filter(this::matches).toList());
    }
    Result result() { return new Result(groups); }

    private boolean matches(Object row) {
        var text=switch(row) {
            case Schedule r -> words(r.title(),r.place(),r.note(),r.date());
            case RepairOrders.Row r -> words(r.title(),r.place(),r.no(),r.unitName(),r.applicant(),r.worker());
            case LeaveService.Row r -> words(r.kind(),r.no(),r.applicant(),r.approver(),r.unitName(),r.start(),r.end(),r.actualEnd());
            case BookingService.BookingRow r -> words(r.venueName(),r.location(),r.purpose(),r.applicant(),r.unitName(),r.no(),
                r.meetingNo(),r.meetingTitle(),r.start(),r.end());
            case AnnouncementService.InboxRow r -> words(r.title(),r.no(),r.publisher(),r.unitName(),r.due());
            case AnnouncementService.SentRow r -> words(r.title(),r.no(),r.publisher(),r.unitName(),r.due());
            case MeetingService.MeetingRow r -> meeting(r.base());
            case MeetingService.HostedRow r -> meeting(r.base());
            case MeetingTasks.Row r -> words(r.title(),r.meetingTitle(),r.meetingNo(),r.assignee(),r.unitName(),r.publisher(),r.due());
            case FoodService.Row r -> words(r.title(),r.hall(),r.no(),r.category(),r.worker());
            case MealService.Shift r -> words(r.hall(),r.date(),r.person(),r.caseNo());
            case PurchaseBook.Row r -> words(r.title(),r.no(),r.person(),r.supplier(),r.hall(),r.projectName(),r.unit(),r.task());
            case TravelBook.Row r -> words(r.no(),r.origin(),r.destination(),r.reason(),r.person(),r.unit(),r.projectName(),
                r.start(),r.end(),r.task(),r.claimNo(),r.archiveNo());
            case ClaimAccess.DeskClaim r -> words(r.title(),r.claimNo(),r.submitterName(),r.unitName());
            default -> throw new IllegalArgumentException("无效的搜索摘要");
        };
        return literals.stream().allMatch(text::contains);
    }
    private static String meeting(MeetingService.Base b) {
        return words(b.title(),b.no(),b.place(),b.publisher(),b.unitName(),b.start(),b.opens(),b.closes());
    }
    private static String words(String... parts) { return String.join(" ",parts).toLowerCase(Locale.ROOT); }
}
