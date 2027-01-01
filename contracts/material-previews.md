# 上传即时预审

仅限经办教师本人，前缀 /api/v1。报账上传成功、草稿载入、材料分类或金额变化时调用，未填金额传 0，未分类传空串，最多 8 件。预审不占预算，也不代表审批通过。

- POST /material-previews 传 {attachmentIds:number[],materialCodes:string[],amountCents:number,retryId?:number}。两数组严格对应，至少 1 件。retryId 是失败项的 taskId，仅手动重试时提交。幂等启动并返回 Report。items 与请求同序，空分类按通用凭证试识别。contract、invoice、receipt、voucher 和未分类支持预审，其他类显示 skipped。仅当任务仍在处理中才查询进度。切换文件后立即清空旧结果及原文，忽略迟到响应。支持不等待而保存草稿或提交，正式审核有独立兜底。
- GET /material-previews?ids=21,22 仅读取本人未正式提交、可访问的预审任务。按传入顺序返回 `items`，每项仅含 taskId、state、version，不返回票据内容，不入队，不更新核对历史。传 1 至 8 个不重复的正整数任务号，忽略 skipped 材料。任一无权访问返回 403，规则或引擎版本失效返回 409，不返回部分结果。
- 双端等待间隔从 2 秒增至 4 秒、上限 8 秒。任一状态或修订版本变化、规则过期时重新读取整单。仅状态查询在暂时断网、限流或服务异常时最多补查两次。重试识别始终由用户发起。Web 隐藏时暂停，移动端离开后取消查询，换件和跨端修正不会沿用上次的提示。
- GET /material-previews/{taskId}/pages/{page} 返回 JPEG，页码从 1 起，box = [左,上,右,下] 均为 0..1。
- POST /material-previews/{taskId}/corrections 传 {version:number,reason:string,changes:{field:string,lineIndex:number|null,value:string|null}[]}，返回 {ok:true}，刷新 Report。version 是 item.version，冲突 409。reason 必填 <= 500 字，changes 为空数组时仅补充说明。发票/签收单字段沿用 VoucherChanges（number、date、totalCents、invoiceCode、buyer、seller、netCents、taxCents，明细 name、quantity、unitPrice、amountCents、taxRate、taxCents）。Cents 传整数字符串分，明细从 0 编号。合同和未识别材料可提交核对说明，修改合同原件用换件。修正自动同步，与草稿保存独立，不覆盖财务原始识别。
- GET /claims/{id}/material-previews 仅财务有单据权限时返回 {items:Snapshot[]}，展示经办人提交时的说明、修正前后值、实际复用情况。保留正式财务编辑及合同复核流程。
 
```ts
// Voucher 即现有 FinanceReview.DocumentReview，Analysis 即 ContractDoc['analysis']，Issue、Edit 同现有财务审核
type Edit = {version:number,attachmentId:number,actor:string,createdAt:string,reason:string,changes:{field:string,lineIndex:number|null,before:string|null,after:string|null}[]}
type Issue = {code:string,level:'warning'|'manual_review',message:string,attachmentId:number|null,page:number|null}
type ScanSuggestion = {field:'amountCents'|'title'|'description'|'project'|'partyA'|'partyB'|'buyer'|'seller',value:string,page:number|null,text:string}
type Item = {id:number,name:string,code:string,taskId:number,version:number,state:'running'|'ready'|'failed'|'skipped',error:string|null,pages:number,voucher:Voucher|null,contract:Analysis|null,history:Edit[],scan:ScanSuggestion[]}
type Report = {ruleVersion:number,riskVersion:number,thresholdCents:number,thresholdBasis:'unit_price'|'line_amount',items:Item[],issues:Issue[],invoiceTotalCents:number|null,receiptTotalCents:number|null}
type Snapshot = {id:number,name:string,code:string,reused:boolean,history:Edit[]}
```

id 表示上传 ID。风险提示同时展示 Report.issues 和各合同 findings、notices。等额核验用经办人修正后的值，正式复核按原件识别，财务独立判断。

## 优先核对

两端复用 [优先级规则](../apps/shared/preview-advice.ts)。整批预审结束后，按重复、材料类型、识别失败、金额与明细、预警和缺项等已有证据提示一项操作。点击材料可打开原文，定位不唯一时仅打开相关页或原件。跨票合计异常列出相关票据，由经办人确定差异来源。其他问题继续保留在材料清单中。规则在端侧运行，不向模型发送原件，不计费。

若原始 PDF 中文正常、识别字段有值，预览页却出现空白或方框，先检查[中文字体与页面渲染](../deploy/coolify.md#票据与合同的中文预览检查)。页图由 API 按原件生成，反复重试 OCR 无法补齐渲染环境缺失的字体。复测时同时检查原件、页图、字段和标注位置。

## 从预审结果填入报账单

每个文件的 `scan` 最多返回三项建议。空数组表示没有可用建议。字段由后端提取，两端复用 [scan-fill.ts](../apps/shared/scan-fill.ts) 进行逐项对照与合并。无需另传图片或调用第三方模型。

单张新上传的发票在识别就绪后，Web 和小程序通过 `autoInvoicePatch` 复用原有扫描建议。仅填空白且有页码依据的金额、标题和事由。已手填、读取已有草稿、报修锁定金额、混合合同、多张票、分析失败、校正记录没有原文页码时，不对相关字段自动写入。票面价税、行金额复算或发票与签收合计不一致时，金额保留给教师手工核对。阈值预警由财务继续处理。撤销仅清除本次仍未修改的自动填入值，手动采纳和手填内容保留。

数电票号码使用 20 位字符串，发票代码允许为空。双栏购销名称用文本位置区分，跨行品名只拼接同页左栏相邻片段。税率和金额粘连时先校验数量乘单价和金额乘税率，再接受修复结果。原件不变，识别和齐套模块的代码版本共同参与预审缓存校验。规则变更后请在原草稿刷新预审，已提交快照保持原样。

| 来源 | 可勾选项 | 采纳效果 |
| --- | --- | --- |
| 发票 | `amountCents` | 仅取价税合计的正整数分字符串，在表单显示为元。签收单和合同金额不参与。维修批复锁定金额时禁用。 |
| 发票 | `title`、`description` | 从有可靠原文的品名拟写标题和事由。未识别到品名时可按销售方拟写。两项分别选择。 |
| 合同 | `project` | 优先读取明确项目名，其次取有区分度的合同标题。填入报账标题，与发票标题互斥。经费项目单独选择。 |
| 合同 | `partyA`、`partyB` 或 `buyer`、`seller` | 按原文角色逐行追加至事由。没有甲乙方时可使用联合审核已提取的明确采购角色。相同行不重复追加。 |

原文页从 1 起算。若采用人工修正后的有效值，扫描建议的 `page` 为 `null`，`text` 标明修正来源。仍可打开原件核对。金额存在歧义、红字作废、未区分票种、低置信度等情况会限制建议，保留手填。多份合同需从同一份选择。

### 多票合并

- 复用现有预审结果。两端按每张发票的有效价税合计以整数分累加，并核对服务端 `invoiceTotalCents`。多票时收起逐票写入按钮，保留每张票的原件入口。金额不一致时显示原值和差额。合并只在本人确认后生效，不累加旧草稿金额、签收单和合同。若每张都有可靠标题建议，可合并去重后补齐空白标题和事由。
- 原件、内含不同发票的文件（`multiple_invoices`）、同票多副本（`duplicate_invoice_copy`）、号码、识别文本或本人在审和归档记录提示重复或混票时，暂停合并。号码缺失、购买方有冲突、金额或明细勾稽异常、预审未完成、合计超限时也不自动合并。已锁定的报修金额不能更改。
- 采纳前再次读取同批报告。另一端修正、票据增删、金额调整或风险提示改变后重新核对。单张票命中本人历史时，停用自动补空，仅允许人工核对后选择字段。校内跨人员查重留给有权限的财务。
- 预审补录和财务修改共用[明细操作与重算协议](voucher-review.md)，每次修正后重新按有效值比较。

修改所选项须重新确认。采纳前刷新预审，核对任务、版本、附件、表单原值及建议。采纳只修改本地表单，金额变化沿用制度预检与预算试算。跨端续填要保存云草稿。换件后重新预审，手动采纳的文字须重新核对。审批只认正式提交的数据及原件，建议和勾选状态不作为审批依据。

## 重试、失效与复用

- 只允许经办人修正本人尚可编辑的、状态为 `ready` 的预审。合同及无法分类的已识别材料只能补核对说明。状态为 `failed` 时，可显式重试该项、换件或提交原件交财务处理。两端同时修正同一版本时，收到 409 的一端须刷新后核对最新记录。
- 预审按学校、经办人、上传 ID、文件摘要、分类、材料规则、风控版本和引擎版本匹配。只调整报账金额会重新比较合计。换件、改分类或更换规则版本后，旧任务的修正不会自动套到新任务。
- 提交时保存当前附件对应的修正版本及复用状态。仅命中且完成的原始识别可供正式审核复用，其他情况由正式审核接手。正式流程仍执行全校范围的查重、材料联合审核及合同人工复核。

参见[跨端验收记录及截图](../output/材料即时预审联调/验收记录.md)和[票据补录、多票合并与识别复测](../output/票据补录与多票报账/验收记录.md)。
