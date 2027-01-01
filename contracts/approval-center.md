# 审批配置中心

配置操作仅限超级管理员，前缀 /api/v1/admin/approval-center。读取用户、机构用现有 GET /api/v1/admin/directory。所有变更成功均返回最新 Center。时间为北京时间 YYYY-MM-DDTHH:mm。配置、交接使用版本校验，冲突返回 409 请保留输入并刷新。

```ts
type Module = 'claim'|'leave'|'repair'
type Stage = 1|2|3|4 // 部门负责人、财务、分管领导、校领导
type Route = { unitId:number, version:number, approvers:(number|null)[] }
type Delegate = { id:number,unitId:number,stage:Stage,userId:number,agentId:number,start:string,end:string,reason:string,status:'scheduled'|'active'|'expired'|'revoked' }
type Task = { key:string, module:Module, objectId:number, no:string, stage:Stage, unitId:number, ownerId:number, userId:number, effectiveId:number, current:boolean, version:number, position:number, kind:"primary"|"co"|"added" }
type Change = { id:number, action:string, actor:string, detail:string, reason:string, at:string }
type Center = { now:string, required:{version:number,stages:Stage[]}, rules:Rule[], routes:Route[], delegates:Delegate[], tasks:Task[], history:Change[] }
```

- GET 根路径返回 Center。每部门提供一条 Route，未配置时 version 为 0。approvers 固定四项，对应四级人员 ID，null 为按角色自动匹配。配置仅影响新单和退回重提。第一级共用于请假、销假和收费维修报价。二三四级用于报账。请假按计假时长可增加第三级分管领导、第四级校领导，跳过财务。任务 current 表示当前可审批，false 为在途后续节点或请假等待销假。userId 是名义负责人，effectiveId 是当前实际办理人。history 为最近 100 条操作，action 和 detail 是可直接展示的中文。
- POST /routes 传 {unitId,version,approvers,reason}。四名指定人应互异。候选限启用账号，stage 1 须本部门 department_head，2 全校 finance，3 全校 supervising_leader（自动模式仍限本部门，显式配置可跨部门分管），4 全校 school_leader。自动模式沿用原规则。
- POST /delegates 传 {unitId,stage,userId,agentId,start,end,reason}。按部门、级别和原担当生效，原担当和代理均须符合对应资格。开始含、结束不含。禁自代理、重叠及代理链。POST /delegates/{id}/revoke 传 {reason}。
- POST /handover 传 {keys:string[],toId:number,reason:string}。从 tasks 勾选同一 unitId、stage、userId 多个 key（最多 100 项）或单条交接。key 为不透明版本标记。可改派当前及未到达的节点，不修改已批记录。拒绝申请人、原负责人和路由上其他审批人；目标存在生效代理时仍按代理规则办理。统一成功或均不生效。
- 所有 reason 必填，最长 200 字。自动路由避免自审。设置明确人员后若自审或所选岗位人员冲突则拦截提交。

## 全校报账必经岗位

学校模式（`school`）的所有报账均按「部门负责人 → 财务人员 → 分管领导 → 校领导」顺序审批。无论金额、类别或部门，四级主审均须由不同于经办人的四名合格人员签署。Web「审批配置中心 → 必经岗位」显示四个锁定岗位，超级管理员调用 POST `/required` 也会返回 409。此要求只针对报账，其他业务仍按各自流程审批。

新校初始化时写入四级要求 V1。旧学校升级后立即按四级校验，若旧版本未要求四级，首次成功提交新单或退回重提时自动追加四级版本。升级后请按以下顺序检查。

1. 在「必经岗位」检查缺少主审的启用规则，逐条补齐或停用。命中旧短流程的试算和提交会返回 409，包含通配类别。停用的规则保留历史，重新启用仍须通过校验。
2. 旧单已走完整四级路线的，继续沿用原有人员与会签安排。旧在途单缺少主审时无法加签、通过或归档，由当前办理人退回，经办人按更新后的规则重新提交。已归档单据的原岗位版本、签署和证据保持不变。
3. 试算并提交新单，核对四级主审和会签安排。审批、归档复核提交时冻结的岗位与实际签署，代理和交接只调整合格办理人，会签、加签不能替代主审。

演示和本地非学校模式保留可配置的必经岗位。超级管理员用 POST `/required` 提交 `{version,stages,reason}`。版本 0 沿用 [1,2]，可分别增加分管领导和校领导，每次变更追加版本并写入操作记录。保存时按校加锁，版本过期或存在冲突规则返回 409。数组须升序、无重复。未变化、缺少部门或财务、调整原因空白均返回 400。收紧要求前应补齐或停用冲突规则，放宽要求不会自动缩短现有规则。在途单据按原版本验证。

## 按部门、类别和金额选取报账路径

Web「审批与制度 → 审批流程 → 报账流程规则」。先配置部门默认岗位，再按校方制度维护规则。默认四级路径仍须可用，尤其要检查没有规则覆盖的金额段。试算选择一名真实在岗的经办教师，显示名义主审及会签人。临时代理按实际办理时刻解析。

| 字段 | 用法 |
| --- | --- |
| id、version、unitId | 新建时前两项传 0，更新时带原值，不能变更所属部门。版本过期返回 409 |
| name、enabled | 规则名称 1 至 40 字。停用保留历史，恢复时重新校验资格及重叠 |
| category | procurement 采购、repair 维修、rental 租赁、service 服务、travel 差旅，或 `*` 全部类别 |
| minCents、maxCents | 整数分，含起点、不含终点。下限可为 0，上限为 null 表示不限 |
| stages | 1 部门负责人、2 财务、3 分管领导、4 校领导。学校模式启用规则只允许 [1,2,3,4]。非学校模式可另选 [1,2]、[1,2,3]、[1,2,4]，须包含全部必经岗位 |
| coSigners | 额外会签数组，每项含 stage、userId，只能选已启用的岗位。总计最多 8 名，无会签传空数组 |

以上字段组成 Rule。POST `/rules` 传 Rule 全部字段和 reason，返回更新后的 Center。POST `/preview` 传 `{ownerId,category,amountCents}`，返回 `{ruleName,steps:[{stage,userId,name,kind}]}`。服务端从所选教师读取所属部门。具体类别优先于通配，均未命中时按默认四级。对同部门同类别，启用区间不得重叠，相邻区间可以共用边界。例如 128.50 元至不足 200 元的小额采购，传 12850 和 20000，恰好 200 元归下一档。

配置或停用规则与提交使用学校写锁协调。匹配时先固定额外会签人，再从现有岗位选择互不重复的主审。指定人不合格、自审或人手不足时明确拒绝提交，没有降级绕过。普通报账、草稿提交、采购对账及维修转报账都按实际提交的部门、类别和金额计算。采购事前申请仍走自身审批和合同审核，分派只依赖部门和财务。请假以[年度假别和工时门槛](leaves.md)独立选级，复用在岗校验、代理、交接和部门岗位配置。销假仍由部门负责人确认，维修报价沿用原规则。

## 报账办理与归档

下列路径从 `/api/v1` 开始，按每个版本自身的可见权限执行。

- 单据的 `flow` 包含 ruleName、ruleVersion、version 和 steps。ruleVersion 是提交时保存的审批规则版本，默认规则为 0。version 是本单审批安排的并发校验值，与材料制度版本无关。steps 按实际岗位排序，每个签署人有 stage、name、kind、state、reason。kind 取 primary、co、added，分别代表主审、配置的会签、在途新增的加签。state 取 waiting、pending、approved、rejected、closed。退回后未签位显示已终止。审批意见记录也返回 kind。
- GET `/claims/{id}/signers` 仅向当前待签人返回 `{items:[{id,name,unitName}]}`。POST 同一路径传 `{stage,version,userId,reason}`，返回更新后的 Claim。额外加签上限为每版 8 人，须为同岗位合格人员。排除申请人、已分派或已签署人员、当前代理及该单财务跟进交接人。加签立即派发并行待办，发起人仍须签署。
- POST `/claims/{id}/decisions` 使用当前 stage 和 flow.version。原四级单人流程兼容未传 version 的旧请求。配置规则或多人签署必须带 version，避免旧客户端误判终审。加签、交接或阶段变化会更新校验值，同一环节的其他人单独签字不改变安排。审批事务锁住单据并复查身份、资格、代理及未签状态。
- 同级所有主审、会签及加签都同意才推进。财务必须逐项处理合同、签收和风险问题，已有本轮财务签名后禁止再次修改票据字段。财务环节全员通过后只创建一条正式复核跟进责任，默认由财务主审的实际签署人承担，后续仍可独立交接。后续审批继续校验晚到风险。
- 任何一人退回立即终止本轮。普通报账释放本版预算占用，[采购报账](purchases.md)按采购规则恢复预占，[差旅申请生成的报账](travel.md)恢复原申请整笔预占。补件提交建立新版本并重新匹配规则，保留既往意见。末级通过时核验冻结岗位、会签、加签事件及实际签名后，在同一事务完成扣减、核销、归档和消息投递。审批单只打印归档版本的实际签署人，Excel 历史含各次退回。
- 当前、后续未签位可交接，不能改动已签意见或以同一人代签多次。短期代理和交接沿用原配置中心。财务主审已签但其他财务尚未签时，应先办结本环节或退回，再调整主审岗位。停用或调岗前须调整启用规则中的会签人。

## 生效范围与交接

| 操作 | 对新申请的影响 | 对已提交单据的影响 |
| --- | --- | --- |
| [导入人员](staff-import.md) | 新启用账号可参加自动匹配，可指定为审批人 | 现有分派不变 |
| 调整审批人 | 报账和请假在提交或退回重提时分派，收费报修按每次报价分派 | 不追溯，销假沿用该请假的负责人 |
| 临时代理 | 按业务部门、原负责人、级别匹配 | 在指定时段切换未办节点，到期或撤销时恢复。若代理人是申请人或同一报账其他节点的审批人，该单仍归原负责人 |
| 在途交接 | 不改变部门配置 | 报账可选当前及后续节点，请假可选当前及后续待审、负责销假的部门负责人、已批待销假及销假中，报修可选报价待审及其挂起状态。历史审批记录不变 |

库内按 UTC 保存代理时段，接口按北京时间读写。数据库在鉴权时直接判断有效期，后台每 5 秒检查待办提醒的接收人是否需要切换。代理人实际签署的报账归入其已处理列表。请假和报修仅在相应待审状态授予代理权限，审批结束后从业务事件及管理中心记录核查办理人。

停用、调岗或移除角色前，先更新指定审批人，撤销相关有效及计划中的代理，交接剩余在途节点。系统对不再符合岗位要求的变更返回 409。组织管理员只能查看审批分派所需的单号、人员、部门、阶段与变更记录，管理身份不授予查阅报账原件或代签权限。

数据结构见 [020](../infra/mysql/init/020_approval_center.sql) 和 [038](../infra/mysql/init/038_flexible_approval.sql)。升级检查及回退边界见[学校迁移说明](schema-migrations.md)。API 定义见 [OpenAPI](campus-api.openapi.json)。复测步骤见[验收记录](../output/组织审批联调/验收记录.md)。
