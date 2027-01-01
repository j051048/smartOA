# 报账智能财务复核

上传后由经办人使用[即时预审](material-previews.md)。提交时复用符合条件的原始识别结果。GET /api/v1/claims/{id}/material-previews 单独展示经办人核对记录。财务修正版本与经办人版本各自递增。

[图文标注、人工修正及审核报告](voucher-review.md)沿用本接口。返回值反映当前保存的票据数据，原始引文、坐标和变更历史单独保留。

有权复核的财务可在票据识别结束后点击「票据异常解释」。启用 `voucher` 且满足[学校模型接入条件](ai-gateway.md)时，至少要识别出一份发票或签收单，并启用申报和识别类型涉及的智能体。修改票据后按最新版本重新核对。模型解释不会变更票据字段、核算或审核结论。

仅财务人员可读取当前有权查看的报账版本。在有权读取的详情页，GET /api/v1/claims/{id}/review 查询已有结果，POST 同路径传 {} 运行或重试。POST 加入后台队列后立即返回，已有可用结果会直接复用。新提交自动入队，GET 返回 running 时约 3 秒轮询一次，离开详情即停止。读取与重试均会重新核验权限。每次读取重新比对同校其他有效单据，避免缓存导致漏看后提交的重复报账。均需人工确认，复核不改变审批。

```ts
type Result = {
  status: 'not_run' | 'running' | 'warning' | 'manual_review'
  requiresManualReview: true
  thresholdCents: number
  thresholdBasis: 'unit_price' | 'line_amount'
  updatedAt: string | null
  claimAmountCents: number
  invoiceTotalCents: number | null
  receiptTotalCents: number | null
  documents: DocumentReview[]
  issues: Issue[]
  editVersion: number
  sourceToken: string
  canEdit: boolean
  history: Edit[] // 见图文复核协议
}
type DocumentReview = {
  id: number // 与 Claim.attachments[*].id 一致，原件从现有鉴权端点下载
  name: string
  declared: string // 材料 code
  state: 'not_run' | 'running' | 'ready' | 'failed' | 'skipped'
  kind: 'invoice' | 'receipt' | 'unknown'
  engine: string | null
  pages: number
  cached: boolean // 该份材料的结果是否来自其他相同文件的识别缓存
  number: string | null
  invoiceCode: string | null
  totalCents: number | null
  netCents: number | null
  taxCents: number | null
  date: string | null
  buyer: string | null
  seller: string | null
  lines: {name:string,quantity:string|null,unitPriceCents:number|null,unitPrice:string|null,amountCents:number|null,taxCents:number|null,taxRate:string|null,page:number,line:number,box:number[],evidence:string,confidence:number}[]
  evidence: {field:string,value:string,page:number,line:number,box:number[],text:string,confidence:number}[]
}
type Issue = {
  code: string
  level: 'warning' | 'manual_review'
  message: string // 中文，涉及其他报账时不含对方单号、文件名和经办人
  attachmentId: number | null
  page: number | null
}
```

金额字段以 Cents 结尾时为整数分。unitPrice 保留原始精度，按元传字符串，taxRate 为百分数。置信度为 0 至 1，原生 PDF 提取的置信度不代表票据真实性。按本版单据口径，单价比较 unitPriceCents，行合计比较 amountCents，达到 thresholdCents 即高亮。预警代码分别为 unit_price_at_or_above_limit 和 line_amount_at_or_above_limit。初始按单价 100000 分，含等号。发票和签收单两组各自对照报账金额，不能叠加。部分识别失败或缺金额时相应组总额可能为 null。总体 issues 包含全部风险与人工核验项（含单文件异常）。相同原件或发票号码提示疑似重复，其他未授权单据不返回单号、金额和人员。未识别或服务不可用请人工核对，不应作为自动通过或拒绝的依据。

## 复核范围

- 提交事务写入每份凭证的任务。后台单进程逐份执行并在 105 秒后超时，因异常重启而中断的任务最多约 140 秒后标记失败，财务人员可点重试。已明确为合同、事前申请单、会议纪要或行程单的附件跳过票据解析。原件仍可查阅。
- 附件、材料类别、学校、文件摘要、模型及提取代码版本共同约束识别结果复用。每次打开按该版报账绑定的[风控版本](risk-center.md)中的 `threshold_cents` 重新计算。没有独立风控版本的旧单继续使用报账材料版本中的 `receipt_limit_cents`。风控中心的规则试算面向新报账，票据修正试算始终沿用该单的阈值。
- 同一报账的其他版本不参与查重。本版本内不同附件，以及同校其他在审或已通过单据，比较原件摘要、识别后的规范化全文摘要、8 位或 20 位数字发票号码。20 位数电票直接比较完整号码。8 位旧票只有在双方都有代码且代码不同时才排除同号提醒。查重使用财务当前生效的修正值，试算不会改写历史。跳过的材料仍能比对原件摘要。
- 本单内多份已识别原件相同或发票号码疑似重复时，受影响的票据合计返回 `null`，保留原件和风险供逐张核对。与其他报账的重复只预警，不把其他报账金额混入本单。联合审核另按有效份数检查齐套性。文件内有多张发票或相同发票的多个副本时，先拆分或换件。所有判断均保留人工复核。
- 对票据按分校验明细、税额和合计，发票与签收单采用独立汇总。两边都有明细时，按归一化的品名核对数量。不能推断计量单位换算或未展示的折扣。请人工核对原件、红字冲销、部分报销、同票拆分、税率以及名称相近的品项。
- 未登录返回 401，非财务或单据不可见返回 403，伪造复核参数返回 400。只有当前能签署二审的财务可试算和追加修正。保存时若本版已有任何财务签名，返回 409。会签、加签时请在首人签署前核对完所有字段。确需再改时由当前审批人退回补正。修正不会写回原件、识别缓存或审批决定。
