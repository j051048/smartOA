# 图文财务复核

沿用 `/api/v1/claims/{id}/review`，GET 查询[当前结果](finance-review.md)。POST 仅接受空对象，启动识别或重试。attachmentId 使用 Claim.attachments 中的 id。财务登录后通过请求头传递令牌。详见 [OpenAPI](campus-api.openapi.json)。
 
- GET /api/v1/claims/{id}/review/{attachmentId}/pages/{page} 返回 image/jpeg，page 从 1 开始。
- POST /api/v1/claims/{id}/review/preview 返回试算后的 Result，不写库。POST /api/v1/claims/{id}/review/corrections 按相同输入保存且返回最新 Result。两者均为财务二审本人，已办和归档只读。每次只改一份票据，但重算整笔报账。仅 ready 且 kind 为 invoice/receipt 可改。变更单据或并发写入冲突 409。
- GET /api/v1/claims/{id}/review/export 返回 XLSX，附件名可前端用 财务审核-单号-R版次.xlsx。仅有该版本读取权限的财务人员可导出。允许带失败或缺件提示的报告。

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
// 仅发票可改 invoiceCode、buyer、seller、netCents、taxCents、taxRate。
// 所有 *Cents 输入是整数字符串分（前端按元编辑，0-999999999999 分）。unitPrice 输入以元为单位的小数字符串，最多 16 位小数，unitPriceCents 自动按分四舍五入。quantity 正十进制，整数最多16位，小数最多12位。taxRate 为百分数，例如 "13"，0-100，最多8位小数。
// date 修正值格式 YYYY-MM-DD。发票号码以字符串保留 8 或 20 位数字。20 位数电发票无需另填代码，旧票有代码时为 10 或 12 位数字。name/buyer/seller 最多 120 字，单据编号最多 64 字。
// 数量乘单价后按分四舍五入。与发票行金额一致时，高精度单价本身不产生精度提醒。
// 重算保留各独立填写金额，数量×单价与明细金额、明细与票面、税额合计及报账金额不相符都提示，不静默改动金额。
```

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
history 按版本号倒序。editVersion 从 0 开始。before / after 同 value 原始格式，也可为 null。line 是首行 1-based，box 为合并原文区域归一化的四个数，左上角原点，与合同一致。原单的 revision 与 editVersion 相互独立。

## 数据与权限

[材料联合审核](joint-review.md)就绪后，Excel 报告会在七张基础工作表后加入材料齐套、材料比对、联合提示、材料原文、核对意见五张工作表。保存票据修正后联合审核自动使用新值，保留原始字段引文。

- 接口只接受白名单字段。试算和保存均核对原件摘要、识别批次及修正版本，保存时与审批锁定同一报账修订。页面试算后再编辑会使试算失效。遇到 409 请重新读取，避免覆盖同事的修正。
- 人工补录不会伪造原文位置。仅支持修正识别成功的发票和签收单票头、已有明细，不能添加明细或修改原件。跨行证据框覆盖所引用的多行，同一行对应多个字段时重复点击可切换。旧记录如无坐标需重新识别。
- 修正以新增记录写入 [campus_voucher_edit](../infra/mysql/init/008_voucher_edit.sql)。修正结果不写入 OCR 缓存，另一份同内容的附件不会继承修正。重试会保留已修正的附件。风控中心和跨报账查重使用已保存值，原文及其摘要仍来自原件。
- 财务导出的工作簿反映导出时刻的审核状态，分为审核摘要、票据清单、明细核算、风险提示、字段证据、修正记录和审批历史。页码、行号与引文用于回到系统核对。报告不嵌入原图或令牌，未识别的税额和金额不补零。下载页图、报告及保存修正会分别留下审计记录。

## 复用来源

- [票据提取](../services/risk/finance_fields.py)沿用 nexus-ai-kuaiji 的标签边界、原文绑定与分值校验，以及 nexus-ai-command 的 InvoiceOCRTool 字段定义。[识别进程](../services/risk/finance_worker.py)复用本地校验方式，核验原文、页行与坐标。
- 票据与合同共用后端 LocalDocumentProcess 和 [Web 标注组件](../apps/web/src/AnnotatedPage.vue)，复用加载权限、翻页缩放、框选定位及切换附件时取消旧请求的处理。
- [报表](../apps/api/src/main/java/cn/campus/office/platform/VoucherWorkbook.java)沿用现有 LedgerWorkbook，复用两个中台的 reports/xlsx.py、data_export_service.py 的单元格写入、列宽和冻结表头逻辑。处理票据和导出均在本机完成。
