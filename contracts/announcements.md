# 行政通知与主动回执

沿用 /api/v1、Bearer 及 JSON。administrator、super_admin 在 Web 发布和管理各自发布的通知，收件对象为启用的校内业务账号（teacher、department_head、finance、supervising_leader、school_leader）。独立维修员、外协和管理账号不在收件范围。保留原报账 /notifications API 和未读口径。日期 due 为北京时间 YYYY-MM-DD，含截止当日，过期仍可回执。其他时间为 UTC ISO 字符串。

```ts
type Audience = { units:{id:number,name:string}[], users:{id:number,name:string,unitId:number,unitName:string}[], today:string }
type Announcement = {id:number,no:string,title:string,publisher:string,unitName:string,due:string,createdAt:string,overdue:boolean}
type InboxRow = Announcement & { readAt:string|null,ackAt:string|null,unread:boolean,remindCount:number,lastRemindAt:string|null }
type OfficeFile = {id:number,name:string,size:number}
type InboxDetail = InboxRow & {body:string,files:OfficeFile[]}
type SentRow = Announcement & { total:number,readCount:number,ackCount:number,remindCount:number,lastRemindAt:string|null }
type Recipient = {id:number,name:string,unitName:string,readAt:string|null,ackAt:string|null,remindCount:number,lastRemindAt:string|null,available:boolean}
type SentDetail = SentRow & {body:string,recipients:Recipient[],files:OfficeFile[]}
type Publish = {requestId:string,title:string,body:string,due:string,unitIds:number[],userIds:number[],recipientIds:number[],attachmentIds?:number[]}
```

- 附件沿用[会议材料的上传规则](meetings.md)。通知发布人和已打开通知的收件人可下载附件，其余人不能通过附件编号读取。下载不代替主动回执。相同请求号重发需保持附件编号和顺序一致。
- GET /announcements/audience 返回 Audience，按部门只选直属人员，另可指定人员。两组按 id 并集去重。POST /announcements 传 Publish，返回 SentDetail。title 1–100 字，body 1–5000 字纯文本，due 今天或以后至 2099-12-31。unitIds、userIds 可分别为空，recipientIds 为前端预览最终收件人 id 列表，至少一人，服务器重算不符 409。requestId 同报修。发布后按当时名册固定收件人和部门。
- GET /announcements/sent 返回 SentRow[]，GET /announcements/{id} 返回本人发布的 SentDetail。readCount 为所有曾打开人数（包含已回执），未读=total-readCount，待回执=total-ackCount。remindCount 在发布侧为催办批次数，在收件侧为个人被催次数。Recipient.id 是用户 id，available=false 当前不可送达，历史记录仍计入。
- POST /announcements/{id}/remind 传 {requestId,userIds:number[]}，明确传入要催办的收件人 id，支持勾选部分或传全部可催人员。返回 {sent:number,detail:SentDetail}。服务端跳过已回执及失效账号，不向名单外发送，催办只影响待回执者。重复请求不重复发送。POST /announcements/{id}/export 传 {scope:'all'|'pending'} 下载 Excel xlsx，pending 为所有未回执名单。
- GET /announcements/inbox 返回 InboxRow[]，POST /announcements/{id}/open 传 {} 返回 InboxDetail，首次打开设置 readAt，清除本次未读提示。POST /announcements/{id}/ack 传 {} 返回 InboxDetail，须先打开，重复回执保留首次 ackAt。收件列表及工作台不计已读。超期以尚未回执且超过截止日为准。
- GET /workbench 增加 announcements:InboxRow[]（仅本人尚未回执，按截止日升序，无权用户空数组）。待办排在当天日程之后、请假之前，不加入我的申请。原报账未读数与 announcements.filter(a=>a.unread).length 合并显示在铃铛，消息中心能进入行政通知。催办会重新点亮收件人的提醒（unread=true），保留原 readAt，不冲掉已读统计，不生成重复待办。可在收件箱刷新时 GET /announcements/inbox。报账通知“全部已读”仅限报账。
