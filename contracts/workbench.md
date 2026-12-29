# 工作台与个人日程

前缀 /api/v1，沿用 Bearer 登录。所有已登录账户均可使用自己的日程，管理员不取得财务数据。日期、时段均按北京时间，ISO 时间戳为 UTC。

工作台读取报账、[报修工单](repairs.md)、[请假](leaves.md)、[行政通知](announcements.md)、[会议](meetings.md)、[场馆预约](venues.md)、[食堂安全](food.md)、[陪餐管理](meals.md)和[采购对账](purchases.md)摘要。教师读取本人申请，审批人读取当前有权审批的事项。打开原单时服务重新校验权限。两端先显示逾期及当天的个人待办，然后是会议签到、待回执通知、场馆预约、请假与销假、报修、报账审批、退回补件、未来日程。浏览器本地草稿不参与汇总。

首页最多展示 8 项常用服务。「全部应用」按岗位分组，可按名称和别名搜索。首页统计和展开明细使用相同的待办和申请列表，今日安排使用 todayCount。待办数与消息未读数分别计算。

「申请进行中」只统计本人申请，按[双端共用规则](../apps/shared/desk-progress.ts)筛选。报账只计审批中，食安计待核实、待整改、待复核，预约计待审、已批准，请假计待审、已批准、销假中，报修计提交到待验收的各节点（含维修方退回重报和暂停）。已验收工单转报账后只计在审报账。本人待补件的退回报账在待办中，草稿和归档不计入进行中。点数字进入筛选明细，可切换查看全部历史。

bookings 对管理人员只列当前待审预约。业务用户可查全部本人申请，退回待修改的记录进入待办。过期、已取消或已结束的记录仍可在历史列表查询。

meetings 仅列本人待签到会议，按签到开始时间升序。未开放时可查看安排，开放后用微信小程序扫码签到。签到成功或签到截止后从待办移除，个人出勤记录仍可在会议列表查阅。

announcements 只列本人待回执的通知，按截止日升序，不进入「我的申请」。打开后仍需主动确认才移出待办。铃铛显示报账未读加行政通知新提醒，催办点亮提醒且保留首次阅读时间。

本机检查可用 `node scripts/workbench-check.cjs` 对照八个试点账号和原报账列表，验证跨用户隔离、并发重试与版本冲突。已安装 Python jsonschema 时，将环境变量 `CAMPUS_SCHEMA_CHECK` 设为 `1` 可额外核对请求、响应与 OpenAPI 定义。

```ts
type Schedule = {id:number,version:number,date:string,start:string,end:string,title:string,place:string,note:string,inTodo:boolean,state:'open'|'done',updatedAt:string,leaveId:number|null}
type ScheduleInput = {date:string,start:string,end:string,title:string,place:string,note:string,inTodo:boolean}
type DeskClaim = {id:number,claimNo:string,revision:number,submitterName:string,unitName:string,category:string,amountCents:number,title:string,state:'in_review'|'rejected'|'archived',stage:number,createdAt:string,canDecide:boolean,canResubmit:boolean}
type Workbench = {today:string,pending:DeskClaim[],mine:DeskClaim[],tasks:Schedule[],todayCount:number,repairs:RepairRow[],leaves:LeaveRow[],bookings:BookingRow[],meetings:MeetingRow[],announcements:InboxRow[],food:FoodRow[],meals:MealShift[],purchases:PurchaseRow[],agentWallet:AgentWallet|null}
```

- purchases 只返回本人申请及当前待本人办理的采购单。按 mine 和 todo 进入申请与待办，task 显示下一步，审批归档后的核销状态可从采购原单回看。
- [智能体中心](agents.md)读取 agentWallet 展示本月余额，无消费账户时返回 null。积分不计入待办或申请。
- GET /workbench 返回 Workbench。pending 为待本人审批，mine 为本人提交的最新各报账，tasks 为本人勾选了加入待办且未完成的日程，按日期时间升序。todayCount 含当天未取消日程和已批准的有效假期片段。统一待办汇总 pending、mine 中可重提的记录、tasks、待签到会议、待回执通知及 repairs、leaves 和 bookings 中的待办。food 只返回本人提交和当前待本人处理的食安行，分别进入我的申请与待办。meals 只计本人当天未填报的班次。陪餐异常转入食安事项后，班次退出待办，工单进度在 food 中计一次。我的申请还包含 mine 及本人报修、请假和预约。未读通知独立显示。
- 请假片段的 leaveId 为原申请 id，日程 id 为负数。个人日历按天显示，日末可为 24:00。点击后查看请假原单，不能通过日程接口修改或删除。普通日程 leaveId 为 null。
- GET /schedules?from=2026-12-01&to=2027-01-08 包含两端最多 62 天，返回 Schedule[]，含已完成、排除已取消。按 date/start/id 排序。
- POST /schedules 传 ScheduleInput 加 requestId（12–64 位 A-Za-z0-9_-，重试同一请求幂等），返回 Schedule。POST /schedules/{id} 传 ScheduleInput 加 version，返回 Schedule。POST /schedules/{id}/state 传 {version:number,state:'done'|'open'|'cancelled'}，完成、重新打开返回 Schedule，取消后返回 {ok:true}。版本过期或重复状态 409，按最新数据刷新。已完成先重新打开再编辑，可直接取消。取消不恢复。
- 日期 YYYY-MM-DD，2000 至 2099 年，开始结束 HH:mm，单日且开始早于结束。个人日程可重叠，不占用场馆。title 必填 1–80 字，place 最多 100 字，note 最多 500 字，均为字符串，无值传空串。inTodo 必填布尔值，用户勾选“加入待办”才进入统一待办。
