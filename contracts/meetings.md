# 会议管理、扫码签到与纪要督办

沿用 /api/v1 和 Bearer，发布人及参会资格、预览名册校验、requestId、权限与[行政通知](announcements.md)一致。部门和指定人员合并去重。发布后按当时名单固定。时间除 createdAt 为 UTC ISO 外均为北京时间字符串。start、end、opens、closes 为 YYYY-MM-DDTHH:mm，now、expiresAt、signedAt 为 YYYY-MM-DDTHH:mm:ss，均无时区后缀。

```ts
type MeetingAudience = Audience & {now:string}
type MeetingCreate = {requestId:string,title:string,place:string,note:string,start:string,end:string,opens:string,closes:string,unitIds:number[],userIds:number[],recipientIds:number[],venueId?:number,bookingId?:number,attachmentIds?:number[]}
type MeetingBase = {id:number,no:string,title:string,place:string,start:string,end:string,opens:string,closes:string,publisher:string,unitName:string,createdAt:string,now:string,phase:'upcoming'|'open'|'closed'}
type Attendance = 'pending'|'present'|'late'|'absent'
type MeetingRow = MeetingBase & {status:Attendance,signedAt:string|null}
type MeetingDetail = MeetingRow & MeetingExtra & {note:string}
type HostedRow = MeetingBase & {total:number,present:number,late:number,absent:number,pending:number}
type Attendee = {id:number,name:string,unitName:string,status:Attendance,signedAt:string|null}
type HostedDetail = HostedRow & MeetingExtra & {note:string,attendees:Attendee[],bookingId:number|null}
type MeetingCode = {code:string,now:string,expiresAt:string}
```

- GET /meetings/audience 返回 MeetingAudience。POST /meetings 传 MeetingCreate，返回 HostedDetail。title 1–100，place 1–120，note 0–2000，字段必传。opens <= start < closes <= end，closes 须晚于发布时刻，允许会议正在进行中。会议编号 HY- 加 12 位大写十六进制数。
- GET /meetings/hosted 返回 HostedRow[]，GET /meetings/{id}/attendance 返回 HostedDetail。仅发布人。present 表示准时，不包含迟到。已签到=present+late。开窗前 upcoming，签到中 open，截止后 closed。截止前未签为 pending，截止后未签为 absent。会议开始时间这一分钟内签到也算准时，下一分钟起为 late。签到窗口左闭右开。
- POST /meetings/{id}/code 传 {} 返回 MeetingCode，仅发布人在窗口内生成。临时二维码内容为 campus-meeting:v1:<id>:<43位随机串>，有效期 90 秒或至截止，先到为准。Web 打开时生成，剩约 30 秒刷新，旧码保留至其自身到期。不要在日志或 URL 记录码。
- POST /meetings/{id}/export 传 {} 返回 xlsx，文件名 HY-编号-attendance.xlsx，出勤汇总和全部明细。
- GET /meetings/mine 返回本人 MeetingRow[]，GET /meetings/{id} 返回 MeetingDetail，POST /meetings/{id}/check-in 传 {code:string} 返回 MeetingDetail。仅本人扫码签到。非参会人 403，格式错误或会议不符 400，失效、过期或未开窗 409。重复有效签到保留首次记录。请求不接受客户端时间、代签人或状态。
- GET /workbench 新增 meetings:MeetingRow[]，仅本人待签到（含 upcoming、open），按签到开始时间升序。待办按[工作台规则](workbench.md)统一排序。会后查询从会议列表进入。
- [场地联动](venues.md)支持 venueId 直接占用或 bookingId 关联已批准预约，两者至多传一个。选校内场地时由服务端生成正式地点。无场馆编号的文字地点不占用场馆。取消已关联场馆时同步更新会议地点，保留参会名单及签到。

## 会议材料、纪要和落实督办

数据库 043 起，发布通知、创建会议、发布纪要和提交反馈均可选填 `attachmentIds`，先按[附件接口](office.md)逐份上传，再按展示顺序传编号。每个记录最多 5 份，每份不超过 5 MB，支持 PDF、JPG、PNG。服务器逐份锁定本人上传的文件，拒绝重复编号及已绑定其他业务的原件。文件名、编号和字节数随详情返回，下载重新校验访问权限和文件摘要。关联后的文件不参与临时清理。

1. Web「会议管理」打开本人创建的会议，会议开始后发布一次纪要。参会名单内的在职人员可以看会议材料和公开的纪要正文、附件。纪要会通知全体参会人，单独分派的要求和反馈仅对发布人及该事项当前责任人开放。非参会责任人可见事项和来源会议标题、编号、发布人，不能查看会议原文、纪要或其他人的任务。敏感反馈请放入任务，勿写入公开正文。
2. `POST /meetings/{id}/minutes` 接收 requestId、body（1 至 5000 字）、可选附件及 tasks 数组（0 至 30 项）。正文和附件发布后固定。使用 `POST /meetings/{id}/tasks` 提交 requestId 和 1 至 30 个新事项。每项指定 title（1 至 200 字）、assigneeId 和 due（北京时间日期，不能早于今天）。同批次不能有完全相同的三项值。两种操作均返回 HostedDetail，任一项无效则整批回滚。
3. `GET /meetings/tasks` 返回本人负责或本人分派的事项。`GET /meetings/tasks/{id}` 返回详情和办理历史。Web「会议督办」支持按状态、逾期、人员或会议筛选。双端可从待办和消息进入。具体字段见[共享类型](../apps/shared/meeting-tasks.ts)与[接口定义](campus-api.openapi.json)。
4. `POST /meetings/tasks/{id}/actions` 必传 requestId、version 和 action。重复发送同一次请求只生效一次，返回当前详情。请求号复用但内容不同、办理时版本过期或状态已变化返回 409，失权返回 403。以下操作成功后版本递增。

| 当前状态 | 办理人和动作 | 结果 |
| --- | --- | --- |
| 待落实 pending 或待补充 returned | 责任人 feedback，填写落实情况并可附证明 | submitted，发布人收到待验收 |
| 待落实或待补充 | 发布人 remind，可填写提醒 | 状态不变，记录次数和时间 |
| 待落实或待补充 | 发布人 reassign，填写改派原因、新责任人和截止日 | pending，原责任人退出，新责任人只见本次改派起的记录 |
| 待验收 submitted | 发布人 return，填写补充要求 | returned，责任人可重新反馈，保留历次材料 |
| 待验收 | 发布人 accept，可填写意见 | accepted，任务办结，双方可查历史 |

办理备注 note 最多 1000 字。期限含当日，到期未反馈的待落实或待补充任务进入双方待办。服务默认每分钟巡检一次，每轮超期自动提醒一次，按北京时间同一责任人同一事项每天最多催一次。提交反馈后停止催办。退回重新进入待落实阶段，重新计算是否需要自动提醒。改派后对新责任人重新计数，原记录由发布人保留。责任人失去任职资格时发布人收到待处理提示，需改派。原发布人有未验收任务时，人员管理会拦截停用或取消管理权限。

`CAMPUS_MEETING_SCAN_MS` 可调整巡检间隔，默认 60000 毫秒。单次最多锁定 50 行，已被其他事务锁定的事项由后续巡检处理。任务变化、消息和附件关联在同一事务内提交，外部投递依照[微信授权](wechat.md)。
