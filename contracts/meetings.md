# 会议管理与扫码签到

沿用 /api/v1 和 Bearer，发布人及参会资格、预览名册校验、requestId、权限与[行政通知](announcements.md)一致。部门和指定人员合并去重。发布后按当时名单固定。时间除 createdAt 为 UTC ISO 外均为北京时间字符串。start、end、opens、closes 为 YYYY-MM-DDTHH:mm，now、expiresAt、signedAt 为 YYYY-MM-DDTHH:mm:ss，均无时区后缀。

```ts
type MeetingAudience = Audience & {now:string}
type MeetingCreate = {requestId:string,title:string,place:string,note:string,start:string,end:string,opens:string,closes:string,unitIds:number[],userIds:number[],recipientIds:number[],venueId?:number,bookingId?:number}
type MeetingBase = {id:number,no:string,title:string,place:string,start:string,end:string,opens:string,closes:string,publisher:string,unitName:string,createdAt:string,now:string,phase:'upcoming'|'open'|'closed'}
type Attendance = 'pending'|'present'|'late'|'absent'
type MeetingRow = MeetingBase & {status:Attendance,signedAt:string|null}
type MeetingDetail = MeetingRow & {note:string}
type HostedRow = MeetingBase & {total:number,present:number,late:number,absent:number,pending:number}
type Attendee = {id:number,name:string,unitName:string,status:Attendance,signedAt:string|null}
type HostedDetail = HostedRow & {note:string,attendees:Attendee[],bookingId:number|null}
type MeetingCode = {code:string,now:string,expiresAt:string}
```

- GET /meetings/audience 返回 MeetingAudience。POST /meetings 传 MeetingCreate，返回 HostedDetail。title 1–100，place 1–120，note 0–2000，字段必传。opens <= start < closes <= end，closes 须晚于发布时刻，允许会议正在进行中。会议编号 HY- 加 12 位大写十六进制数。
- GET /meetings/hosted 返回 HostedRow[]，GET /meetings/{id}/attendance 返回 HostedDetail。仅发布人。present 表示准时，不包含迟到。已签到=present+late。开窗前 upcoming，签到中 open，截止后 closed。截止前未签为 pending，截止后未签为 absent。会议开始时间这一分钟内签到也算准时，下一分钟起为 late。签到窗口左闭右开。
- POST /meetings/{id}/code 传 {} 返回 MeetingCode，仅发布人在窗口内生成。临时二维码内容为 campus-meeting:v1:<id>:<43位随机串>，有效期 90 秒或至截止，先到为准。Web 打开时生成，剩约 30 秒刷新，旧码保留至其自身到期。不要在日志或 URL 记录码。
- POST /meetings/{id}/export 传 {} 返回 xlsx，文件名 HY-编号-attendance.xlsx，出勤汇总和全部明细。
- GET /meetings/mine 返回本人 MeetingRow[]，GET /meetings/{id} 返回 MeetingDetail，POST /meetings/{id}/check-in 传 {code:string} 返回 MeetingDetail。仅本人扫码签到。非参会人 403，格式错误或会议不符 400，失效、过期或未开窗 409。重复有效签到保留首次记录。请求不接受客户端时间、代签人或状态。
- GET /workbench 新增 meetings:MeetingRow[]，仅本人待签到（含 upcoming、open），按签到开始时间升序。工作台先显示今日及逾期个人事项，再显示待签到会议，再是待回执通知及原有各项。会后查询从会议列表进入。
- [场地联动](venues.md)支持 venueId 直接占用或 bookingId 关联已批准预约，两者至多传一个。选校内场地时由服务端生成正式地点。无场馆编号的文字地点不占用场馆。取消已关联场馆时同步更新会议地点，保留参会名单及签到。
