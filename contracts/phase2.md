# 材料、台账和站内通知接口

沿用 [现有接口](office.md) 的 /api/v1 前缀、令牌与错误格式。所有金额均为整数分，时间为 UTC 的 ISO 字符串。下列协议补充旧版。

## 批量核定和发布影响

超级管理员从 Web「材料规则」打开批量配置。可跨五类筛选档位、批量调整单项材料份数、移除材料、核定或恢复待核定。批量更新仅作用于当前编辑内容，任一档校验失败则整批保留原值。改变材料会清除受影响档位的核定状态，核对后再核定。撤销只恢复最近一次批量操作，继续手改后不再提供撤销。

POST `/admin/material-policies/preview` 与发布使用同一份 PublishPolicy。预览是读取时的统计，不锁住教师编辑。确认发布时再次校验制度版本和全量规则。版本过期返回 409，刷新后重新核对。恢复历史制度按新版本发布，同样先预览。接口见 [MaterialImpact](campus-api.openapi.json)。

- changes 按类别及新旧金额区间交集列出差异，含起止分值、两份原始分档、材料份数和核定状态。仅改名称、依据或材料排列不会产生清单变化。
- drafts 为在编草稿，returned 为退回待补正，已有补正草稿时只按最新草稿计一次。两组对比当前制度和拟发布制度。已重提的旧版本、已归档和已删除草稿不纳入。
- inReview 按各单提交时的制度对比拟发布制度，仅估算若重提会有什么变化。已在审批的单据仍按冻结制度走完。各分档的在途数表示落入该区间的数量，与逐单比较的结果可能不同。
- total 为该状态总数，changed 为分档或清单有变化的数量，unknown 为缺少有效金额的数量。unconfirmed 和 needsFiles 分别统计变化单据中的待核定和材料份数或类型不符，两者可能重叠。结果不含单号、人员及附件原文。

## 材料

- 统一的材料项 Requirement = {code:string,label:string,min:number,max:number}。每种单独标明最少与最多份数。code 为 2 到 32 位小写字母、数字和下划线，首位字母。label 为 1 到 24 字。0 ≤ min ≤ max ≤ 8 且 max ≥ 1。
- GET /admin/material-policies 仅 super_admin 返回 Policy[] 按版本倒序。Policy = {version:number,name:string,publishedAt:string,publisher:string,rules:Rule[],formal:boolean,basis:string}。第一条为当前生效版本。Rule = {category:string,fromCents:number,toCents:number,requirements:Requirement[],confirmed:boolean}。五类沿用原五个英文 code。每个区间两端均包含，从 1 到 99999999999 分，各类别可独立分档，必须连续无重叠，最多 50 条规则。每档 1 到 8 种材料，code 与 label 在同一档内不可重复，同版同 code 必须同名，最小份数合计 1 到 8。整单总数仍最多 8。本地试点 V1 五类各一档，通用凭证 voucher，1–8 份。本地试点初始化可发布允许选交合同的 V2。正式学校初始化直接创建 V2「校方材料清单待核定」，五类各一档，formal=true、confirmed=false。相应档位核定并发布后才可提交。
- POST /admin/material-policies 仅 super_admin，试点提交 {baseVersion:number,name:string,rules:Rule[]}，可省略每档 confirmed，名称 1 到 48 字。返回新 Policy 并立即生效。每次发布追加一版，恢复历史版本也发布为新版本。baseVersion 必须等于当前版本，否则 409。
- 正式发布另传 formal=true、confirmFormal=true 和 1–200 字的 basis（校方制度或确认依据），每档显式传 confirmed 布尔值。已确认档至少一项必交材料应有明确分类，不能只设通用凭证。每档可不设 A/B/C 或选其中一种必交 1 份，会议纪要 minutes 由该档份数控制。正式发布后不能退回试点版本。发布人与时间沿用原版本表，制度依据、核定档数与版本同事务写入[发布记录](../infra/mysql/init/022_formal_material.sql)。
- 原 POST /reimbursements/precheck 请求不变。返回 ruleVersion、policyName、requirements、formal、confirmed、fromCents 和 toCents。原 band 保持 1 万、10 万提示语义。正式档位以实际返回的起止金额为准，含两端。canSubmit=false 仍表示预检本身不授权。正式制度下未确认档位可保存草稿，直接提交或草稿转提交返回 409。GET /status 的 rulesReady 仅在当前正式版本所有档位已确认时为真。
- POST /claims 沿用 attachmentIds，补充 {ruleVersion:number,materialCodes:string[]}，materialCodes 与 attachmentIds 一一对应。每份凭证只属一种材料。版本不一致返回 409，需重新预检；缺少必填或超限返回 400。已提交版本保留原规则，退回重提使用最新版。仅在初始 v1 兼容两字段都省略的旧请求。Claim 新增 ruleVersion、policyName。关联材料在 Claim.attachments 中增加 code 和 label。上传原始接口仍返回 {id,name,size}。
- 建议的常用可选材料 code 见 voucher 报账凭证、invoice 发票、contract 合同、receipt 签收单、purchase_approval 采购审批单、application_a/b/c 事前申请单 A/B/C、minutes 会议纪要、itinerary 行程单、acceptance 验收单。允许自定义。采购五项草稿与核验范围详见[材料联合审核](joint-review.md)。

### 五类分档示例与校方确认

Web「材料规则 → 载入五类分档示例」只替换本地待编辑内容。示例金额按 1 万元、3 万元、5 万元起依次选用 A、B、C，C 档截至 10 万元含并要求会议纪要。区间外示例仅列基础材料。全部 25 档默认待确认，发布依据为空。以上数值不代表校方制度。

| 业务 | 示例材料 |
| --- | --- |
| 采购 | 发票、签收单、采购合同 |
| 维修 | 发票、维修明细、完工凭据 |
| 设备租赁 | 发票、租赁协议、设备清单 |
| 服务 | 发票、服务合同、验收单 |
| 差旅 | 发票、出差审批单、行程单 |

各类合同或租赁协议统一归入 contract，便于进入合同风控。管理员应按校方文件修改材料和每档上限，明确两个等号及区间外清单。修改分界会重置相邻两档的核定状态，修改材料会重置本档。保存并发布后，退回重提按最新制度复验并填写补正说明。原版本及历史单据不变。详见[接口定义](campus-api.openapi.json)。

## 财务归档查询与 Excel 台账

- Web 归档台账和小程序归档列表调用 `GET /claims/archive/page`。按当前角色校验，财务可查校内归档，教师限本人，审批人限符合当前岗位和部门权限的本人已办记录。系统管理及外协账号无权访问。仅返回摘要、总笔数、以分为单位的十进制总金额字符串及归档时间上限。打开详情时另行校验单据权限并加载材料和审批意见。
- `page` 从 1 开始，`size` 默认 20，最大 100。按归档时间和修订 ID 降序。可传 `category`、`start`、`end`（北京时间归档日，含首尾）及 `keyword`（单号、档号、标题、经办人或部门，百分号和下划线按字面匹配）。跨业务搜索用空格分词的 `terms` 代替 `keyword`，每次最多取 100 条摘要，另按 `GET /claims?scope=processedOpen` 读取当前岗位已审但尚未归档的单据。保留旧版 `archive`、`processed` 列表供兼容调用。
- Web 已办记录、小程序已处理入口传 `scope=processed`。须有审批角色，依原已办权限限制本人签批记录和财务交接记录，财务不能在此查看全部归档。以提交日期筛选，修订 ID 降序，支持 `keyword`、`category`、`start`、`end` 及 `state`（审批中、已退回、已归档）。未归档记录的归档编号、归档时间均为空。已办列表翻页的 `snapshot` 为首屏返回的修订 ID 上限。
- 归档初次查询不传 `snapshot`，后续翻页沿用响应中最新归档时间的 Unix 毫秒值。新归档时间晚于此值的单据刷新后可见。该时间上限无法锁定不同请求间的事务，同毫秒补入或权限变化可能改变结果。翻页和分卷发现总笔数变化时提示重新查询。
- 仅财务可调用 `POST /claims/archive/export` 下载 XLSX。Web 传 `{"filter":{"keyword":"","category":"","start":"","end":"","snapshot":1798646400000,"total":2001,"batch":2}}`，沿用同一筛选条件、时间上限和总笔数，卷号从 1 开始，每卷最多 2000 笔。服务端重新筛选，在同一事务内读取相应单据及审批记录并逐笔审计。空卷或笔数冲突须刷新查询。仍支持原有 `{"ids":[1,2]}`，仅接受 1 到 2000 个不重复的正整数，两种方式互斥。

## 站内通知

- 所有业务账号 GET /notifications → {unread:number,items:Notice[]}，倒序，包含已读。Notice = {id:number,claimId:number,claimNo:string,title:string,body:string,kind:'pending'|'progress'|'rejected'|'archived',createdAt:string,read:boolean}。title 和 body 为系统产生的中文标题与简短提示，不包含附件或敏感详情。部门、角色或授权变化后不可见的通知不再返回。
- POST /notifications/{id}/open {} 重新校验权限并标为已读，返回最新 Claim，可按 canDecide、canResubmit、state 打开相应页面。旧单据的提醒打开对应旧版，不自动跳转新单。POST /notifications/read-all {} → {ok:true}。GET /notifications/unread → {unread:number}。
- 提交后提醒当前分派人，审批通过后通知经办人和下一位分派人，退回或归档后通知经办人。通知与业务变更在同一事务写入。同一报账版本、节点、接收人和事件只记一次。直接处理待办也会标记对应提醒已读。通知正文区分报账版本，不包含审批意见。旧单不补发历史通知。上述接口管理站内报账提醒。符合绑定、订阅和模板条件时，[业务消息](wechat.md)可另行投递微信短提示。
