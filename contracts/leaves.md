# 请假审批与个人日程

负责人、限时代理、待销假节点交接规则见[审批配置中心](approval-center.md)。审批历史保留实际办理人。

前缀 /api/v1，沿用 Bearer。teacher 经办教师发起，department_head 所属部门负责人审批，排除本人。假别沿用同事 DEMO。start、end、actualEnd、now 均为北京时间 YYYY-MM-DDTHH:mm，精确到分钟，结束不含在内，支持跨天。createdAt 等为 UTC ISO 时间戳。表示实际时长，不扣除周末、午休。服务端允许补录已发生的请假，以支持事后补办。

```ts
type LeaveKind = '事假'|'病假'|'其他'
type LeaveState = 'pending'|'returned'|'approved'|'closing'|'closed'|'withdrawn'
type LeaveAction = 'approve'|'return'|'resubmit'|'withdraw'|'report'|'confirm'|'sendBack'
type LeaveRow = { id:number,no:string,version:number,revision:number,kind:LeaveKind,start:string,end:string,
  applicant:string,unitName:string,approver:string,state:LeaveState,actualEnd:string|null,minutes:number,
  mine:boolean,todo:boolean,actions:LeaveAction[],createdAt:string,updatedAt:string }
type LeaveEvent = {version:number,revision:number,action:'create'|LeaveAction,actor:string,note:string,kind:LeaveKind,start:string,end:string,actualEnd:string|null,createdAt:string}
type Leave = LeaveRow & {reason:string,events:LeaveEvent[],now:string}
type LeaveCheck = {minutes:number,now:string,conflicts:{id:number,no:string,kind:LeaveKind,start:string,end:string}[],schedules:{id:number,title:string,date:string,start:string,end:string}[]}
```

- GET /leaves 返回可见 LeaveRow[]，按更新时间倒序。GET /leaves/{id} 返回 Leave。GET /workbench 新增 leaves:LeaveRow[]，只含 todo 或 mine，待办顺序放在今日日程后、报修前。申请汇总 mine 含报账、报修、请假。仅本人和当前所属部门有权审批的负责人可见。原因仅出现在详情，事件按版本升序，create 和 resubmit 的 note 为当版事由。
- POST /leaves/check 传 {start,end,id?}，重提时传原单 id，返回 LeaveCheck。conflicts 为与本人待审批、已批准、销假待确认及已销假实际有效时段的重叠，必须阻止。schedules 为同时段本人未完成个人日程，提示核对，仍可明确确认后提交。不存在冲突时两个数组均空。提交时服务端重复检查。
- POST /leaves 传 {requestId,kind,start,end,reason,acknowledge?:boolean}，返回 Leave。requestId 规则同报修，reason 1–500 字。发生个人日程冲突时须主动确认并传 acknowledge:true，保留原日程。日期 2000–2099 年。
- POST /leaves/{id}/actions 传 {version,action,note?}，返回 Leave。resubmit 仅传 {version,action,kind,start,end,reason,acknowledge?:boolean}。report 额外必传 actualEnd 为实际返岗时间，须晚于 start 且不晚于服务端当前时间。note 最多 500 字，return 和 sendBack 必填。旧版本/冲突 409。仅显示 actions 中操作。
- pending 待审批，负责人 approve 批准、return 退回，教师可 withdraw 撤回。returned 已退回，教师 resubmit 修改重提（revision 增加、保留单号）、withdraw 撤回。approved 已批准，请假开始后教师 report 申请销假，进入 closing 待确认。负责人 confirm 确认销假为 closed，或 sendBack 退回销假到 approved。withdrawn 已撤回。教师在退回修改、到期未销假或销假被退回时为 todo，负责人在 pending、closing 为 todo。实际提前返岗须确认后才释放剩余时段，晚返岗记录实际时间，假期最多计至原批复结束，不自动延长。
- GET /schedules 和 todayCount 含本人批准、销假待确认及已销假有效时段。按日切分，结束可为 24:00，跨日自动显示。Schedule 增加 leaveId:number|null，普通日程为 null。请假使用稳定的负 id，title 为请假类型加状态，note、place 空，inTodo=false；已销假为 done。只读，点击按 leaveId 打开请假详情，不走日程编辑/完成/取消。请假操作后同步刷新个人日程、工作台与待办。
