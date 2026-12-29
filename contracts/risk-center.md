# AI 风控管理中心

接口前缀 `/api/v1/`，使用现有身份认证。风控规则独立编号，按提交版本锁定。

## 看板、记录和反馈

[材料联合审核](joint-review.md)的提示纳入财务来源，编码以 joint_ 开头。财务保存本版联合审核意见后，相关提示计为已复核。票据修正或合同处置使该意见失效时，系统按新结果重新列示。原单中的核对意见与管理中心逐条反馈分别保存。

财务可查看当前本人可访问的单据风险，不能借此查看他人待审。超级管理员只看全校匿名汇总和规则，不能查记录或反馈原文。其他角色不开放管理中心。

- GET `risk/center` 财务可选 query 为 q（单号、部门、事由，最长 60 字）、from、to（北京时间 yyyy-MM-dd，提交日含两端）、kind（contract / finance）、level（high / medium / low / manual）、status（open / reviewed / corrected）、page（默认 1）、size（默认 15，最大 50）。不筛选时省略字段。超级管理员只允许空查询。统计与过滤结果一致，翻页不重算口径。返回 Center。
- GET `risk/records/{key}` 仅财务，返回 Detail。key 为服务端生成的稳定安全标识，限字母、数字及短横线。
- POST `risk/records/{key}/feedback` 仅财务，body 为 {baseId:number,action:'correct'|'dismiss'|'confirm'|'withdraw',note:string}，baseId 是最新一条反馈 id，无记录传 0，note 必填 1–500 字。withdraw 撤回当前有效反馈。返回最新 Detail，冲突 409。仅追加意见，不改原始识别和审批，历史可追溯。confirm 计入 reviewed，correct/dismiss 计入 corrected，withdraw 恢复无反馈状态。
- 每项合同检查或每条财务提示计一条记录。识别失败或无结果须可追踪。原合同逐项纠正、排除及已复核信息计入状态。列表不携带引文，详情可从 revisionId 跳回原单查看证据。

```ts
type Level = 'high'|'medium'|'low'|'manual'
type RiskRow = {
  key:string, revisionId:number, claimNo:string, revision:number, title:string, unitName:string,
  createdAt:string, kind:'finance'|'contract', code:string, label:string, level:Level,
  status:'open'|'reviewed'|'corrected', message:string, policyVersion:number,
  attachmentId:number|null, page:number|null, historical:boolean
}
type Center = {
  total:number, page:number, size:number, claims:number,
  levels:Record<Level,number>, kinds:{finance:number,contract:number},
  statuses:{open:number,reviewed:number,corrected:number},
  top:{kind:'finance'|'contract',code:string,label:string,count:number}[],
  rows:RiskRow[]
}
type Feedback = {id:number,action:'correct'|'dismiss'|'confirm'|'withdraw',note:string,actor:string,createdAt:string}
type Detail = {record:RiskRow,history:Feedback[],reviewNote:string|null} // 最新在前
```

## 在线规则

- GET `admin/risk-policies` 超级管理员读取 Policy[]，当前生效版本在前。
- POST `admin/risk-policies` 超级管理员提交 {baseVersion:number,reason:string,thresholdCents:number,thresholdBasis?:Basis,paymentDays:number,warrantyMonths:number,checks:Check[]}，返回新 Policy。恢复历史时以当前版本为 baseVersion 重新发布历史参数并写原因。并发冲突或相同参数 409。reason 必填 1–200 字。仅改预警口径即可发布，省略 thresholdBasis 时沿用生效版。
- GET `risk/current` 所有已登录用户可读 {version:number,thresholdCents:number,thresholdBasis:Basis}。POST `risk/receipt-preview` 按该版口径试算，单价传 {unitPriceCents:number}，行合计传 {lineAmountCents:number}，同时提交两种金额或口径不匹配返回 400，刷新后按最新版本重试。
- thresholdCents 1–99999999999 分，达到即预警。发票和签收单同用一套口径。unit_price 比较单价，line_amount 比较行金额，缺失时提示按原件人工核对，不用整票合计或数量乘单价替代。阈值为 1,000 元时，2 件各 600 元按单价不预警，按 1,200 元行合计预警。
- paymentDays 1–90 天含上限，warrantyMonths 1–120 个月，短于下限提醒。checks 固定为 imbalance、exemption、payment、acceptance、warranty、jurisdiction 六项，至少启用一项。每项 keywords 为 0–20 个补充词，每个去首尾空白后 2–32 个字符，去重，不支持动态脚本或正则。level 仅指定补充词风险级别，停用项须人工核对。
```ts
type Check = {code:string,enabled:boolean,keywords:string[],level:'high'|'medium'}
type Basis = 'unit_price' | 'line_amount'
type Policy = {version:number,reason:string,thresholdCents:number,thresholdBasis:Basis,paymentDays:number,warrantyMonths:number,checks:Check[],publishedBy:string,publishedAt:string}
```

## 统计和保留范围

- 看板只统计符合当前筛选条件的记录。每个报账版本分别计数。合同按每份合同的每个检查项统计，无结果时展示任务状态。财务按提示统计，预警归为高风险，识别异常或待核对项归为人工。风险等级表示原始提示，纠正后仍可按原等级查到。
- 财务审批结束不会把所有票据提示标为逐项确认。合同已完成的处置自动映射到对应检查项，单独提交的反馈优先。撤回后恢复原处置状态。已不再命中且曾有反馈的提示标为历史，仍计入列表与统计，只可撤回当前反馈。
- 报账事务保存规则版本。旧单默认按风控 V1 展示，财务沿用当时材料版本中的单价限额。[口径表](../infra/mysql/init/023_risk_basis.sql)按学校与风控版本保存，新建前的历史版本按单价计算。新单和补件重提绑定当时已发布版本，识别重试、票据修正、风控中心和 Excel 沿用该版阈值与口径。合同结果缓存包含风控版本，票据仅复用识别事实。金额均按整数分比较。
- 现有试点按 64 个报账版本分批读取，在服务端汇总并分页，查询无需再次执行 OCR。跨报账查重基于当时的在审及归档集合。此实现尚未在大规模校级历史库压测。

## 复用来源

| 逻辑 | 来自两个中台的对应实现 | 校园项目落点 |
| --- | --- | --- |
| 发布前校验当前版本、原规则保留、交易内审计 | nexus-ai-kuaiji 的 accounting/review_policy.py | [RiskPolicies](../apps/api/src/main/java/cn/campus/office/platform/RiskPolicies.java) |
| 风险原因整理、绑定原始证据、人工反馈仅作记录 | nexus-ai-kuaiji 的 accounting/review_risk.py 和 nexus-ai-command 的 services/artifact_feedback_service.py | [RiskCenter](../apps/api/src/main/java/cn/campus/office/platform/RiskCenter.java) |
| 反馈错误绑定目标及版本、看板百分比 | nexus-ai-kuaiji 的 review-operation-feedback.ts 和 nexus-ai-command 的 AgentOpsOverview.tsx | [前端校验和统计](../apps/web/src/risk-center.ts) |
| 规划六项读取、去重并保留引用、校验覆盖范围 | 两个中台此前已移植的运行时 | [合同 Agent](../services/risk/contract_agent.py)和[只读运行时](../services/risk/contract_runtime.py) |

本机执行中文规则和补充词匹配，没有自动训练或外部模型调用。关键词按 Unicode NFKC 归一化后忽略空白，保留标点和大小写。补充词只能提高或补充提醒，停用检查项会提示人工核对。
