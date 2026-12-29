# 报修与维保

收费报价每次送审都按[审批配置中心](approval-center.md)确定部门负责人，支持限时代理、在途交接及挂起后恢复。RepairRow.approver 为本次待审报价的有效审批人姓名，其余情况或维修方查看时为空。

统一前缀 /api/v1，复用 Bearer 登录和 /attachments 上传、下载。角色 teacher、department_head、administrator、super_admin、repairer、vendor。后两者为独立账号。Web 与小程序共用下列字段。所有时间戳 UTC，金额为整数分。

时效与权限按当前环节判定。改派、名册停用、改换外协公司、到期和撤销名册授权会使原派单失效。恢复名册后须重新派单。只解除服务号绑定会停用服务号入口及投递，保留有效工单的站内权限。外协只读初始报修信息和本次获派以来的检修记录，不能凭上传人身份读取已失权的工单照片。费用由使用部门负责人审批，不能自批。对旧版本操作返回 409，未获授权返回 403。

名册按现有维修账号管理，公司名最多 100 字，联系人最多 60 字。启用时要填写联系人、5–32 位电话（至少 5 个数字），外协还需公司及有效截止日，按北京时间判定，当天仍有效。外协可单独[绑定微信服务号](repair-official.md)。未配置或未绑定时仍保留站内待办。

```ts
type Provider = {id:number,name:string,kind:'internal'|'external',company:string,contact:string,phone:string,expiresOn:string,enabled:boolean,available:boolean}
type RepairFile = {id:number,name:string,size:number}
type RepairRow = {
 id:number,no:string,version:number,title:string,place:string,applicant:string,unitName:string,
 state:'new'|'assigned'|'checking'|'pricing'|'returned'|'working'|'paused'|'accepting'|'closed'|'draft'|'submitted'|'rejected',
 worker:string,amountCents:number,quoteVersion:number,createdAt:string,updatedAt:string,
 mine:boolean,todo:boolean,actions:string[],overdue:boolean,approver:string,assignment:number,
 followup:{dueAt:string,lastAt:string,count:number,canRemind:boolean,declined:boolean,needsReassign:boolean,delivery:string,reason:string}
}
type RepairEvent = {version:number,action:string,actor:string,note:string,amountCents:number,quoteVersion:number,basis:string,createdAt:string,files:RepairFile[]}
type Repair = RepairRow & {description:string,providerId:number|null,events:RepairEvent[],budgetHint:string,claimId:number|null,claimNo:string,claimState:string,
 reminders:{version:number,stage:string,actor:string,automatic:boolean,createdAt:string}[]}
type RepairSource = {id:number,no:string,place:string,amountCents:number,quoteVersion:number,description:string,files:RepairFile[]}
```

- GET /repairs 返回可见的 RepairRow[]。GET /workbench 增加 repairs 为与本人待办或发起相关的 RepairRow[]。todo 加入待办，mine 加入我的申请。GET /repairs/{id} 返回 Repair 详情，events 从旧到新，首项 create 含报修照片。claimId 为有关联且当前账号可查看的最新报账 id，否则 null。budgetHint 仅审批人和发起人可见。overdue 表示当前环节已达到时限。服务号入口须带原始 assignment 查询参数，失效返回 403，不回退到普通入口。
- GET /repairs/providers 返回 Provider[]，含尚未登记的维修账号，id 为用户 id。管理员 POST /repairs/providers/{id} 传 {company,contact,phone,expiresOn,enabled} 返回 Provider，expiresOn 为 YYYY-MM-DD，内部人员 company、expiresOn 可空串。派单只选 available。名册由 Web 管理。
- 教师 POST /repairs 传 {requestId,title,place,description,attachmentIds} 返回 Repair。请求号同报账，标题 1–80 字、地点 1–120、描述 1–1000，附件 1 至 4 张 JPG/PNG。
- POST /repairs/{id}/actions 返回最新 Repair。仅传 {version,action,note} 加下面指定的附加字段。note 为 0–500 字，要求说明时必填，actions 只列允许的操作。附件先走 POST /attachments 获得 id，必须为本次新上传，每次 1 至 4 个。所有事件含当时费用与版本，无报价时均为 0。
- 行政 assign 派单或改派加 providerId，reject 驳回并填原因，pause 挂起填原因，resume 恢复。维修员 accept 接单，decline 拒接填原因，free 确认免费，quote 报价或变更加 amountCents、basis（1–500 字费用依据）、attachmentIds（现场照片），note 必填费用明细。变价后暂停，重新审批。
- 当前维修员在 checking、returned、working 环节可以提交 progress，note 必填，attachmentIds 可省略或为 0 至 4 张新上传的本人现场照片。记录工单版本、操作人和时间，提醒申请人。进度照片不作为已批报价和验收完工的报账凭据。
- 部门负责人 approve 同意费用，return 退回调价、terminate 终止均填原因。维修员 finish 完工必填维修记录 note 和 attachmentIds（完工照片）。申请人 rework 返工必填原因，confirm 验收，convert 生成收费维修报账草稿。已转草稿状态 draft 可重复 convert，服务端仅生成一份。教师在 draft 打开报账填单，提交后工单状态 submitted。免费验收状态 closed。
- 教师 GET /repairs/{id}/draft 返回 {repairId:number,category:'repair',amountCents:number,title:string,description:string,source:RepairSource}。使用原预检、材料和预算选项，POST /claims 额外传 repairId，类别金额锁定。来源完工凭据与报价照片在 source.files 另列，发票等材料按原规则补齐。Claim 增加 repair:RepairSource|null，退回重提时一并传 repairId。原单审批人可查来源与下载凭证，无须访问维修后台。

## 催办与超时

- POST `/repairs/{id}/remind` 传 `{version}`，返回更新后的 Repair。行政按 `canRemind` 手动催办当前办理人。过期版本、同环节重复手动催办、无有效办理人返回 409。每个环节自动和手动催办各最多一次。催办不增加工单版本。发出前重新核对当前人员和工单。
- 默认从环节开始计 24 个自然小时，达到时限即标记超时。Java 配置 `campus.repair.timeout-hours` 可设 1–720。后台默认每分钟处理至多 50 个超时环节。每次进度反馈更新工单版本，沿用当前环节的计时及催办次数。暂停不计时，恢复后从恢复事件重新计时。验收完成、驳回或转报账后不再计时。
- 待派或授权失效时通知行政。待接、检查、退回调价和维修中通知有效维修人员，报价审批通知当前审批人，验收通知报修人。超时同时提醒行政。名册失效时行政可改派。明确拒收、失败或投递结果不明时，行政收到异常待办，不重发结果不明的事件。
- `followup.dueAt` 为本环节截止时间，`lastAt` 为最近一次催办时间，均无值时返回空串。行政可读 `declined`、`needsReassign`、当前版本服务号状态及原因。行政查看全部催办记录，其他人仅查看本人收到的记录，维修人员还受派单代次限制。
