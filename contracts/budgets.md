# 预算控制与经费管理

归档后的付款、回单和凭证见[付款与入账](payments.md)。付款、失败重试及银行冲正都沿用已核定的预算支出。

首次启用分两步。学校超级管理员在[学校模块](admin-console.md#发布学校模块)确认发布「预算管理」，财务再发布年度计划。自首个预算年度起，全校报账均受经费校验约束，缺少当年计划或部门可用项目会阻止提交。首次发布前请核对所有经办部门。关闭模块不能撤销已发布计划。

[事前采购](purchases.md)的未转报账预占计入 heldCents。按采购单号查预占、转出、退回恢复或结清释放，按报账号查转入、退回释放或归档扣减。转入转出在同一事务内完成。

[差旅申请](travel.md)预占预计总额。报销时只把实报部分转到报账单，剩余部分仍在原申请预占。退回后恢复整笔差旅预占，归档时按实报总额扣减并释放余量。借款支付、抵扣、补付和还款不会重复扣减预算。

所有接口沿用 /api/v1 前缀与登录令牌。金额均为整数分，日期为 UTC ISO 字符串，预算年度以北京时间公历年计算。财务角色管理预算，教师仅看所在部门可用项目，其他审批人通过已有报账详情查看本单的经费记录。超级管理员和行政管理员不获得预算明细。

```ts
type Status = 'normal'|'warning'|'exhausted'
type Balance = {limitCents:number,heldCents:number,spentCents:number,availableCents:number,status:Status}
type Project = {code:string,name:string,balance:Balance}
type Unit = {unitId:number,unitName:string,balance:Balance,projects:Project[]}
type Edition = {version:number,reason:string,actor:string,createdAt:string,limitCents:number,warningPercent:number}
type Overview = {year:number,currentYear:number,version:number,warningPercent:number,required:boolean,
  balance:Balance,units:Unit[],directory:{unitId:number,unitName:string}[],history:Edition[],years:number[]}
type Plan = {year:number,baseVersion:number,limitCents:number,warningPercent:number,reason:string,
  units:{unitId:number,limitCents:number,projects:{code:string,name:string,limitCents:number}[]}[]}
type Options = {year:number,version:number,required:boolean,unitId:number,unitName:string,warningPercent:number,projects:Project[]}
type Funding = {year:number,version:number,projectCode:string,projectName:string,
  state:'held'|'spent'|'released',amountCents:number,availableAfterCents:number,
  warning:boolean,heldAt:string,settledAt:string|null}
type Event = {id:number,year:number,unitId:number,unitName:string,projectCode:string,projectName:string,
  claimNo:string,revision:number,kind:'hold'|'spend'|'release',amountCents:number,availableAfterCents:number,
  actor:string,createdAt:string,warning:boolean}
type Ledger = {page:number,total:number,size:number,rows:Event[]}
```

- GET budgets 或 budgets?year=2026 返回 Overview。财务专用。years 为已发布年度。未编制时 version=0、units=[]、warningPercent=80，未设上限的 balance 全零且 status=normal。GET budgets?year=2026&version=1 可查某次已发布配置，历史额度不代表当前可用余额。
- POST budgets 传 Plan 返回 Overview。财务发布整年计划或调整，baseVersion 为现行版本，初次用 0。可编制当年至未来 5 年，历史年度只读。warningPercent 为 1-100 整数，reason 1-500 字。年度上限 1-999999999999 分。每年 1-200 个部门，每部门 1-100 个项目，部门及项目上限 0-999999999999 分。项目编码为大写英文字母或数字开头的 2-32 位大写字母、数字、下划线、短横线，年度全校唯一。项目名 1-64 字。下级额度之和不能超过上级额度，存量部门和项目编码须保留，不可跨部门移动，可修改名称或将未使用额度调至零，任何一级均不得低于已用加占用。超限或版本过期 409，格式错误 400。
- GET budgets/ledger?year=2026&page=1&size=15 返回 Ledger。财务专用。year 必填，可选 unitId、projectCode、kind、q（单号、项目或部门关键字最多 60 字），页码从 1 开始，size 最多 50。
- GET budgets/options 返回 Options。教师专用。仅本部门当年项目。已发布计划的首年起 required=true，后续年度缺少计划或部门无项目时禁止提交。未启用时保留原流程。使用率按 (占用+已用)/额度 计算，达到预警线提示，等于上限允许，超过拒绝。零额度不可用。
- POST claims 在 required=true 时必须额外提交 budgetYear、budgetVersion、projectCode 三个字段，值从 options 取得。无预算时省略三项，不能传 null。选项请求失败须重试，遇 409 刷新选项、保留表单供核对，不自动再次提交。退回重提以最新年度版本重新选择。Claim 返回新增 budget: Funding | null，历史未纳入的单据为 null。availableAfterCents 为项目该次操作后的可用余额，warning 为提交时是否触发提示。终审扣减、任一节点退回释放。

## 资金和审批的对应关系

每个报账版本使用一个项目。单据的报账金额为占用依据，票据 OCR、AI 提示或试算不会改动报账金额。需要变更报账金额或项目时，先退回再重提。年度可用额包含尚未分配到部门的额度，部门同理。经办人只能使用所属部门已分配到项目的余额。

| 操作 | 占用 | 已扣减 | 可用 |
| --- | --- | --- | --- |
| 查看项目、预检材料、暂存草稿 | 不变 | 不变 | 不变 |
| 提交通过校验 | 增加报账金额 | 不变 | 减少报账金额 |
| 中间节点通过 | 不变 | 不变 | 不变 |
| 任意节点退回 | 减少报账金额 | 不变 | 增加报账金额 |
| 校领导终审并归档 | 减少报账金额 | 增加报账金额 | 不变 |

额度按提交时间所属的北京时间年度选择。跨年终审或退回沿用原年度。重提须使用重提当年的计划。提交时年度、部门或项目任一级达到预警线便记录预警，审批待办沿用该次预警。教师试算仅显示项目级预计值，审批通知不暴露余额。实际资金支付、会计记账和年度结转不在本流程内。

## 事务、版本与复用

- [预算表](../infra/mysql/init/010_budget.sql)按年度追加计划，按报账修订追加流水。每个版本只能有一笔占用和一笔终态，扣减与释放互斥。实时余额由流水和原报账金额汇总，同一笔经费跨计划版本只计算一次。指定 version 时返回该计划发布时的快照。历史项目名称、预算版本和操作余额保留在单据和流水中。
- [报账事务](../apps/api/src/main/java/cn/campus/office/platform/ClaimsApi.java)复用校级锁、提交请求号、原单行锁、权限判定、四级审批、消息与归档。发布预算持有学校排他锁，报账持有共享锁，凡是新增占用、释放、采购与差旅联动，均排他锁定该年度最新计划。普通报账终审只将同一项目的等额占用转为已支出，可用额不变。因此可共享该年度计划锁，仍分别排他锁定报账版本。若后续增加会改变可用额的操作，须从一开始走排他锁分支，避免事务内升级锁。提交与审批使用读已提交隔离级别，等待锁后读取最新余额。拦截或写入失败时单据、审批与经费变动一起回滚。不同项目或版本不得复用同一请求号。
- [经费服务](../apps/api/src/main/java/cn/campus/office/platform/BudgetService.java)与[金额校验](../apps/api/src/main/java/cn/campus/office/platform/Budgets.java)移植了同级项目 `nexus-ai-kuaiji/nexus_backend/app/operations/meter.py` 的 period、exposure、reserve、settle 以及 `accounting/invariants.py` 的整数分处理思路。参照 `nexus-ai-command/supabase/migrations/202610020017_enterprise_call_budget.sql` 对同一额度加锁并只结算一次，按校园 Java/MySQL 事务改写。预算判断不调用模型或中台远程服务。
- 财务归档批量导出复用原有「归档台账」「审批明细」。选中至少一笔纳入预算的归档单时附加「项目经费」，列出项目与版本、操作余额、提交预警和时间。混合导出中旧单保留在原两张表。已退回版本的释放记录在「经费流水」可查。

## 本机复验

启动本机服务后执行 `node scripts/budget-check.cjs verify`。脚本只读已有样例并核对授权、通知、四笔流水、余额、历史版本、Web 查询和 Excel。演示样例保存在 `.local/verification/budgets`，仅供本机试点。首次在未编制预算的空白示范学校使用 `run` 会发布合成预算并产生测试单据，已有年度时拒绝重复初始化。中断后用 `resume` 继续同一示例。

演示中 V1 项目限额 2,500 元，预警线 80%。两次并发提交各 2,000 元，仅成功一笔。V2 将限额调整至 2,000 元，预警线改为 85%。财务退回后可用额恢复至 2,000 元。双击重提生成一个新版本，终审后项目已扣减 2,000 元、占用 0 元、可用 0 元。
