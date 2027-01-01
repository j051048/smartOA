# 图文财务复核

沿用 `/api/v1/claims/{id}/review`，GET 查询[当前结果](finance-review.md)。POST 仅接受空对象，启动识别或重试。attachmentId 使用 Claim.attachments 中的 id。财务登录后通过请求头传递令牌。详见 [OpenAPI](campus-api.openapi.json)。
 
- GET /api/v1/claims/{id}/review/{attachmentId}/pages/{page} 返回 image/jpeg，page 从 1 开始。
- POST /api/v1/claims/{id}/review/preview 返回试算后的 Result，不写库。POST /api/v1/claims/{id}/review/corrections 按相同输入保存且返回最新 Result。两者均为财务二审本人，已办和归档只读。每次只改一份票据，但重算整笔报账。仅 ready 且 kind 为 invoice/receipt 可改。变更单据或并发写入冲突 409。
- GET /api/v1/claims/{id}/review/export 返回 XLSX，附件名可前端用 财务审核-单号-R版次.xlsx。仅有该版本读取权限的财务人员可导出。尚未启动或识别仍在运行时返回 409，识别结束后允许带失败或缺件提示导出。

```ts
type EditBody = {
  baseVersion:number,sourceToken:string,attachmentId:number,reason:string,
  changes:{field:string,lineIndex:number|null,value:string|null}[]
}
// reason 保存必填 1-500 字，preview 可省略或传空字符串。changes 1-500 项，不重复，value=null 表示清空。品名不可清空。
// lineIndex=null 表示票头，可改字段如下
// number 发票号码或单据编号、invoiceCode 发票代码、date 日期、buyer 购买方、seller 销售方、
// totalCents 合计金额、netCents 未税金额、taxCents 票面税额。
// lineIndex 从 0 起表示明细，可改 name、quantity、unitPrice、amountCents、taxRate、taxCents。
// addLine 的 value 是品名，同一个 lineIndex 再给出数量和单价，或直接给出行金额。deleteLine 的 value 必须为 null。
// 仅发票可改 invoiceCode、buyer、seller、netCents、taxCents、taxRate。
// 所有 *Cents 输入是整数字符串分（前端按元编辑，0-999999999999 分）。unitPrice 输入以元为单位的小数字符串，最多 16 位小数，unitPriceCents 自动按分四舍五入。quantity 正十进制，整数最多16位，小数最多12位。taxRate 为百分数，例如 "13"，0-100，最多8位小数。
// date 修正值格式 YYYY-MM-DD。发票号码以字符串保留 8 或 20 位数字。20 位数电发票无需另填代码，旧票有代码时为 10 或 12 位数字。name/buyer/seller 最多 120 字，单据编号最多 64 字。
// 数量乘单价后按分四舍五入。与发票行金额一致时，高精度单价本身不产生精度提醒。
// 修改数量或单价后重算行金额，修改行金额或税率后重算行税额。显式填写或清空优先，票头和报账金额单独核对。
```

## 明细补录和重算

教师在[材料预审](material-previews.md)和财务在独立复核时使用同一套明细规则。预审中保存的补录、删除和修正随单提供给财务查阅。提交时仍只复用原始识别结果，财务对照原件独立核验。

例如原票有两行，第一行误识别，第二行数量应为 3，另有一项漏识别。可以一次提交以下 `changes`。

```json
[
  {"field":"deleteLine","lineIndex":0,"value":null},
  {"field":"quantity","lineIndex":1,"value":"3"},
  {"field":"addLine","lineIndex":2,"value":"投影仪配件"},
  {"field":"quantity","lineIndex":2,"value":"2"},
  {"field":"unitPrice","lineIndex":2,"value":"18.525"},
  {"field":"taxRate","lineIndex":2,"value":"13"}
]
```

- 下标以打开时的版本为准，删除不改变同批次其他行的下标。新增从原有行数起连续编号，空表从 0 开始。删除行不能同时修改。新增行通过 `addLine` 提交品名，不再重复传 `name`。单据最多 500 行，下标为 0–499，保存后读取最新版本再改。
- 例中行金额为 37.05 元，税额为 4.82 元。先按单价的原始精度与数量相乘，四舍五入到分，再用行金额乘百分比税率并四舍五入到分。未提供税率时不推断税额。若要保留与复算结果不同的票面值，显式传入对应金额，即使与修改前相同。金额矛盾保留预警。
- 重算会再次核对明细总计、税额、票面合计、金额阈值、发票与签收单品名和数量差异。缺行和补录有独立提示。删除最后一行会恢复缺行提示。票面合计与报账金额各自保存，避免用推算值替代原件。
- 保存时记录经办人、时间、原因和差异。新增用 `addLine` 记录品名，删除用 `deleteLine` 记录原品名和其余非空字段的原值。重算造成的金额变化也会留痕，每次最多返回 3,000 个差异项。财务修正后，关联的联合审核和签收单复核按新版本重新核对。

Java FinanceReview 嵌套 records 新增字段均追加至既有字段之后，字段顺序如下。金额字段用分，unitPrice 等采用上述元或百分数。evidence 原文不随修正而变化。
```java
Line(..., int line,List<Double> box,String unitPrice,Long taxCents,String taxRate)
Evidence(..., int line,List<Double> box)
Facts(..., Long netCents,Long taxCents,String date,String buyer,String seller)
DocumentReview(..., Long netCents,Long taxCents,String date,String buyer,String seller)
Result(..., long editVersion,String sourceToken,boolean canEdit,List<Edit> history)
Delta(String field,Integer lineIndex,String before,String after)
Edit(long version,long attachmentId,String actor,String createdAt,String reason,List<Delta> changes)
```
history 按版本号倒序。editVersion 从 0 开始。before / after 同 value 原始格式，也可为 null。原始识别行的 line 是首行 1-based，box 为合并原文区域归一化的四个数，左上角原点，与合同一致。手工新增行的 page、line、confidence 均为 0，box 为空数组，evidence 固定为“人工补录（无原文定位）”。这类行不展示定位、置信度或原文引用，关联提示的 page 为 null。原单的 revision 与 editVersion 相互独立。

## 数据与权限

[材料联合审核](joint-review.md)就绪后，Excel 报告会在七张基础工作表后加入材料齐套、材料比对、联合提示、材料原文、核对意见五张工作表。保存票据修正后联合审核自动使用新值，保留原始字段引文。

- 接口只接受白名单字段。试算和保存均核对原件摘要、识别批次及修正版本，保存时与审批锁定同一报账修订。页面试算后再编辑会使试算失效。遇到 409 请重新读取，避免覆盖同事的修正。
- 人工补录不会修改原件。已明确选择发票或签收单且能读取页面、整份未提取到文字的材料，可按原件从空表补录，保留未识别文字的提示。未分类、混合票据、损坏文件或识别任务失败时请核实分类、换件或重试。仅识别引擎提供原文坐标。跨行证据框覆盖所引用的多行，同一行对应多个字段时重复点击可切换。
- 修正以新增记录写入 [campus_voucher_edit](../infra/mysql/init/008_voucher_edit.sql)。修正结果不写入 OCR 缓存，另一份同内容的附件不会继承修正。重试会保留已修正的附件。风控中心和跨报账查重使用已保存值，原文及其摘要仍来自原件。
- 财务导出的工作簿反映导出时刻的审核状态，包含审核摘要、票据清单、明细核算、风险提示、字段证据、修正记录和审批历史。[材料联合审核](joint-review.md)就绪后另附材料齐套、材料比对、联合提示、材料原文、核对意见五张表。页码、行号与引文用于回到系统核对。报告不嵌入原图或令牌，未识别的税额和金额不补零。下载页图、报告及保存修正会分别留下审计记录。

## 复用来源

- [票据提取](../services/risk/finance_fields.py)沿用 nexus-ai-kuaiji 的标签边界、原文绑定与分值校验，以及 nexus-ai-command 的 InvoiceOCRTool 字段定义。[识别进程](../services/risk/finance_worker.py)复用本地校验方式，核验原文、页行与坐标。
- 票据与合同共用后端 LocalDocumentProcess 和 [Web 标注组件](../apps/web/src/AnnotatedPage.vue)，复用加载权限、翻页缩放、框选定位及切换附件时取消旧请求的处理。
- [报表](../apps/api/src/main/java/cn/campus/office/platform/VoucherWorkbook.java)沿用现有 LedgerWorkbook，复用两个中台的 reports/xlsx.py、data_export_service.py 的单元格写入、列宽和冻结表头逻辑。处理票据和导出均在本机完成。
