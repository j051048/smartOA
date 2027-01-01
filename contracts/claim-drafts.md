# 报账云草稿与跨端续填

前缀 /api/v1，复用 Bearer 登录。仅经办教师本人。普通 Web 和小程序报账有有效修改时，停顿约一秒触发云保存，上传或预检未完成时会延后。以“已保存云草稿”和服务端版本为准。详见[教师报账步骤](teacher-delivery.md)。沿用现有附件上传、下载、材料预检、预算选项、报账和报修详情 DTO。

```ts
type DraftFields = {
  category: Category, title: string, description: string, amountCents: number,
  previousId?: number, repairId?: number, ruleVersion?: number, resubmissionNote?: string,
  budgetYear?: number, budgetVersion?: number, projectCode?: string,
}
type SaveDraft = DraftFields & {
  requestId: string, attachmentIds:number[], materialCodes:string[]
}
type CloudDraft = DraftFields & {
  id:number, version:number, createdAt:string, updatedAt:string,
  attachments: {id:number,name:string,size:number,code:string}[]
}
```

- GET /claim-drafts 返回 CloudDraft[]，只含未提交的本人草稿，按最近更新排序。不设分页。GET /claim-drafts/{id} 返回 CloudDraft。可选字段无值时省略。时间 UTC ISO。草稿的附件 id 直接复用上传接口的 id。标签根据预检 code 匹配。
- POST /claim-drafts 传 SaveDraft 新建，返回 CloudDraft。POST /claim-drafts/{id} 传 SaveDraft 加 version 全量更新，返回新版 CloudDraft。requestId 为每次保存的独立请求号（12–64 位英数字、下划线或短横线），相同请求可安全重试。
- category 为现有五类之一。标题和事由可空，最长 100、1000。金额未填用 0。可只传材料，最多 8 份。两数组长度相同，未分类用空字符串。无材料均传 []。预算三字段一起传或都省略。保存不占预算。
- 补件从 claims/{id} 读取退回意见、原材料等，以该退回版本 id 作 previousId，先在云列表中找相同 previousId 的草稿再决定新建。维修带同一 repairId，原单关联不可修改。每个退回版本或报修单只允许一份活动草稿。已提交、删除、版本冲突或其他端已创建同一来源时返回 409，明确提示保留本端内容并刷新再续填。
- POST /claim-drafts/{id}/submit 仅传 {version:number}，返回原有 Claim。提交前保存当前内容和预检 ruleVersion，并用保存返回的新版 version 提交。重复提交同一版本返回同一 Claim，不重复占用或建单。成功自动移出草稿箱。提交失败仍可续填。原 POST /claims 兼容已有调用；云草稿必须经专用接口提交。
- POST /claim-drafts/{id}/discard 仅传 {version:number}，成功返回 {ok:true}。附件从草稿移除不会影响已提交的历史原件。
- 复用原单审批、退回、重提、预算、风控及微信提醒。草稿操作不触发这些流程。两端已有本机草稿仍可打开，用户选择「保存云草稿」后才会同步。

## 退回补正和修改对照

1. 退回后用 `previousId` 打开原申请，原退回意见只读。在小程序或 Web 填写独立的 `resubmissionNote`，最多 1000 字，支持存草稿、跨端继续编辑。保存采用全量表单，省略或传空串会清空说明。新申请不能传该字段。说明写入对应重提版本，不覆盖报账事由和原审批意见。
2. 预检 `formal=true` 且 `confirmed=false` 的档位只能存草稿，正式提交返回 409。正式制度下直接 POST /claims 及草稿重提均须非空补正说明，缺失返回 400，保留草稿且不占用预算。旧试点和历史申请允许缺省。重提后再退回时，下一次需另填说明。
3. GET /claims/{id}/resubmissions 按本次版本向前返回当前账号可见的补正记录。无权读取目标申请返回 403；首次提交返回空数组。上版没有查阅权限时不展示旧申请字段和附件，`before=null`、`files=[]`。对照记录不返回上传编号、文件存储键和下载链接。仅展示原退回原因和本次可见的补正说明、表单。
4. 每次从已提交原件和对应规则还原变更。保留同一原件但改材料类型为改类。同一材料类型恰好移除和新增各一件，按替换显示，即使同名也会标出。多对多无法可靠配对时分别列为移除和新增。金额单位为分。

```ts
type Snapshot = {title:string,description:string,category:Category,amountCents:number,ruleVersion:number}
type Resubmissions = {items:{
  revision:number, reason:string, note:string, before:Snapshot|null, after:Snapshot,
  files:{change:'kept'|'reclassified'|'replaced'|'added'|'removed',before:string|null,after:string|null}[]
}[]}
```

## 业务约束

1. 客户端不传用户、部门、状态、文件路径或余额。附件只传编号和材料编码，服务端从本人上传表中读取文件名、大小及摘要。文件内容不会随草稿列表返回。
2. 只上传不会自动建单。云端保存后，附件仅供当前草稿使用。移除材料、删除草稿或正式提交后解除该占用。已用于其他报账、工单的材料不能直接转用。补件可保留直接上一版已引用的材料，原审批记录和附件不变。
3. 自动或手动保存成功后，其他设备刷新列表或重新打开即可获取云端版本。版本冲突会暂停写入。用户选择核对后，客户端比较上次成功读取或保存的原稿、本端修改和最新云稿。独立修改自动合并，同字段不同修改须逐项选择。项目编号、年度和预算版本一起选择。两端只新增不同文件且总数不超过 8 份时，可保留两端新增材料。两端同时改过附件且涉及换件、删除、同名新增、改类或超限时，须选择一整组材料。合并后重做材料预检和经费核对，按最新版本继续保存，仍需本人确认提交。没有共同原稿、换来源、无权限、已提交或删除时不合并。
4. 新建和更新按用户、请求号与请求内容摘要去重。若该请求之后已有其他修改，则拒绝旧请求并提示重载。提交与删除也核对版本。终态只留用户、草稿号、版本、状态、提交结果及请求去重信息，清除草稿表单和附件引用。
5. 首次从退回单补件时，原项目已经释放占用。两端显示原项目供核对，须重新选择并保存本次经费。继续填写补件草稿时可沿用本次已选项目。预算年度、版本、额度和材料规则以正式提交时服务端校验为准。
6. 提交时使用同一数据库事务完成报账建单、预算占用、原工单关联、审批分派、消息入库和草稿关闭。任何一步失败均回滚，仍能编辑原草稿。无权限返回 403，输入或材料不合法返回 400，版本冲突、超预算、重复来源或规则改变返回 409。

## 上传及断网

同一批最多并行上传两份，成功的材料按选择顺序一次写入表单。失败的文件只在当前页保留临时引用，逐份重试或取消后方可提交。云草稿只含成功上传的材料编号。离页或临时文件失效后，未上传的材料需重新选择。联网事件只恢复未确认的草稿保存请求，沿用原请求号，不能触发提交、授权或审批。缺少联网事件时可手动重试。

构建 Web 和 H5 后运行 `node scripts/draft-resume-ui.mjs`，以离线模拟接口检查两端并发编辑、冲突选择、附件局部重试及顺序。微信真机文件选择、临时文件寿命与网络切换仍须现场验证。

## 未核定的金额档

教师可以在金额、类别和当前制度版本已保存时发起核定提醒，标题、事由和附件可稍后补。调用 `POST /claim-drafts/{id}/policy-reminder`，正文只传 `{"version":1}` 形式的当前草稿版本。服务端按登录人、有效草稿及当前制度推导档位。无权访问返回 403，草稿已变更、已提交或已删除返回 409。

| 返回的 state | 下一步 |
| --- | --- |
| sent | 已写入站内提醒，等待管理员发布制度 |
| already | 本人对当前版本同一类别及金额档已有提醒，无需重发 |
| ready | 当前档已可按清单继续填报，重新预检 |
| changed | 当前制度版本已变更，刷新后再次核对 |

响应同时返回 `ruleVersion`。教师写入沿用账户行锁，按制度版本、类别、档位起点和教师去重。审计事件 `policy.request.<category>.<fromCents>` 关联制度版本记录，不记录草稿编号、原件、具体报账金额或用途。仅超级管理员可调用 `GET /admin/material-policies/reminders` 查看当前版本未核定金额档的类别、上下限和去重人数。工作台和制度页显示站内提醒，无微信外发。发布新版本后旧提醒保留在审计中，新版本仍未核定的档位可重新提醒。

发提醒不提交、不占用经费。核定后沿用原草稿，按新清单检查缺件、重新选择已变化的经费项目并确认提交。服务端仍执行版本、附件、预算、审批权限和人工复核检查。

接口定义见 [OpenAPI](campus-api.openapi.json)。数据结构见 [019_claim_drafts.sql](../infra/mysql/init/019_claim_drafts.sql)，复测步骤见[本机联调记录](../output/跨端报账联调/验收记录.md)。
