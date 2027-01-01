# 合同复核协议

上传、预审和提交后的合同初筛自动使用既有规则。开启合同初筛和 `contract` 场景后，具备完整合同查看权限且非经办人的复核人员可在分析已就绪的合同上点击「合同风险语义分析」。[模型建议](ai-gateway.md)仅基于已提取的证据，不能替代逐项处置。命中初筛缓存不代表发生过模型调用。

前缀 /api/v1。合同上传与其他凭证一起走已有提交流程，材料 code 为 contract。试点允许 0 至 2 份合同。GET /claims/{id}/contracts 返回 Report，上传后并行[预审](material-previews.md)，提交时优先复用同源同版结果，缺失或失效时自动入队，状态 running 时每 3 秒刷新。POST /claims/{id}/contracts {} 仅财务可用，手动启动旧单和重试失败任务。报账无合同无需调用。GET /claims/{id}/contracts/{attachmentId}/pages/{page} 鉴权读取原文预览图，响应 image/jpeg。页码从 1 开始。文件 id 均对应 Claim.attachments 的 id。

```ts
type Report = {
  status:'not_run'|'running'|'ready'|'failed'
  canReview:boolean // 当次财务本人待二审
  complete:boolean // 所有合同均已人工复核
  scope:'preview'|'full'|'summary'
  documents:ContractDoc[]
}
type ContractDoc = {
  id:number, name:string, taskId:number, attempt:number,
  state:'not_run'|'running'|'ready'|'failed', error:string|null, cached:boolean,
  engine:string|null, pages:number, analysis:Analysis|null, review:Review|null
}
type Analysis = {
  partyA:string|null, partyB:string|null, schoolRole:'A'|'B'|'unknown',
  amountCents:number|null, notices:string[],
  findings:Finding[]
}
type Finding = {
  code:string, title:string, level:'high'|'medium'|'low'|'manual',
  reason:string, suggestion:string, evidence:Evidence[]
}
type Evidence = {page:number,line:number,text:string,confidence:number,box:number[]}
type Review = {
  reviewer:string, reviewedAt:string, summary:string, manual:boolean,
  decisions:{code:string,decision:'confirmed'|'corrected'|'dismissed',note:string}[]
}
```

Python analyze(pages) 直接输出以上 Analysis（Java 负责金额对照追加 notices）。六项 findings 顺序和 code 固定为 imbalance、exemption、payment、acceptance、warranty、jurisdiction。无可靠证据时不伪造，使用 manual 或 low 并说明局限。每条 evidence 必须是输入原文整行，page、line 从 1 开始，box 为左上角原点 0..1 的 [x1,y1,x2,y2]。页图上按等级红黄蓝框注，点击框或证据能查看说明。多处证据可切换。

POST /claims/{id}/contracts/{attachmentId}/review 逐份合同一次提交复核，body={taskId,attempt,manual:boolean,summary:string,decisions:[{code,decision,note}]}，返回最新 Report。summary 必填 1–500 字，note 0–300 字，纠正或排除时 note 必填。ready 时 manual=false 且六项各一次，需主动选择，无默认同意。failed 或 running 时可显式选择按原件人工复核，manual=true，decisions=[] 并填 summary。已完成不可覆盖，只有当前二审财务在未复核的文档上可操作。财务同意前检查每份已复核，随时允许退回。识别失败不妨碍人工处置。无合同报账和旧审批不受影响。

若原件只列采购方和供应方，能分别可靠提取两个不同主体时，`notices` 提示原文称谓和名称。未标明甲乙方时保留空值，`schoolRole` 为 `unknown`，由财务对照合同核实校方角色和风险方向。Web 将未能提取的主体或金额标为「未识别」。

「系统初筛结果」保留原等级。单份合同有复核记录或整单 `complete=true` 时可显示「已复核」。只有摘要或预览权限时也能看到整单完成状态，单份 `review` 为空不能据此认定财务漏审。

## 权限与记录

先验证当前用户能否读取这版报账，再按实际分派返回相应范围。只有当次分派的二审财务可从 Web 或小程序提交处置，分管领导也不能通过普通附件接口获取合同原件。

| 身份 | scope | 可见内容 |
| --- | --- | --- |
| 经办教师本人 | preview | 原件、风险等级和原文定位，隐藏详细原因、建议与财务处置记录 |
| 一审负责人 | preview | 原件、风险说明和原文定位，隐藏财务处置详情 |
| 二审财务、终审校领导、有归档权限的财务、当前受交接的财务跟进人 | full | 原件、标注和财务记录。跟进权限仅限交接版本，不能重签原二审 |
| 分管领导 | summary | 仅六项等级、简要提示和整体完成状态。无原件、页图、引文、签约主体和逐项意见 |
| 管理员、无关人员 | 无 | 拒绝访问 |

同校同原件、相同材料规则和识别版本可复用机器分析。重新计算与本次报账金额的差额，多份合同时提示逐份核对。人工复核只绑定该版附件任务，缓存和重提均不复制。重试仅针对未处置的失败项，识别轮次或结果状态已变化时返回 409，须刷新核对。识别在人工复核之后完成时仍可供查阅，财务记录保留按原件复核的方式和时间。
