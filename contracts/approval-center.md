# 审批配置中心

仅超级管理员，前缀 /api/v1/admin/approval-center。读取用户、机构用现有 GET /api/v1/admin/directory。所有变更成功均返回最新 Center。时间为北京时间 YYYY-MM-DDTHH:mm。配置、交接使用版本校验，冲突返回 409 请保留输入并刷新。

```ts
type Module = 'claim'|'leave'|'repair'
type Stage = 1|2|3|4 // 部门负责人、财务、分管领导、校领导
type Route = { unitId:number, version:number, approvers:(number|null)[] }
type Delegate = { id:number,unitId:number,stage:Stage,userId:number,agentId:number,start:string,end:string,reason:string,status:'scheduled'|'active'|'expired'|'revoked' }
type Task = { key:string, module:Module, objectId:number, no:string, stage:Stage, unitId:number, ownerId:number, userId:number, effectiveId:number, current:boolean, version:number }
type Change = { id:number, action:string, actor:string, detail:string, reason:string, at:string }
type Center = { now:string, routes:Route[], delegates:Delegate[], tasks:Task[], history:Change[] }
```

- GET 根路径返回 Center。每部门提供一条 Route，未配置时 version 为 0。approvers 固定四项，对应四级人员 ID，null 为按角色自动匹配。配置仅影响新单和退回重提。第一级共用于请假、销假和收费维修报价。二三四级用于报账。任务 current 表示当前可审批，false 为在途后续节点或请假等待销假。userId 是名义负责人，effectiveId 是当前实际办理人。history 为最近 100 条操作，action 和 detail 是可直接展示的中文。
- POST /routes 传 {unitId,version,approvers,reason}。四名指定人应互异。候选限启用账号，stage 1 须本部门 department_head，2 全校 finance，3 全校 supervising_leader（自动模式仍限本部门，显式配置可跨部门分管），4 全校 school_leader。自动模式沿用原规则。
- POST /delegates 传 {unitId,stage,userId,agentId,start,end,reason}。按部门、级别和原担当生效，原担当和代理均须符合对应资格。开始含、结束不含。禁自代理、重叠及代理链。POST /delegates/{id}/revoke 传 {reason}。
- POST /handover 传 {keys:string[],toId:number,reason:string}。从 tasks 勾选同一 unitId、stage、userId 多个 key（最多 100 项）或单条交接。key 为不透明版本标记。可改派当前及未到达的节点，不修改已批记录。拒绝申请人、原负责人和路由上其他审批人；目标存在生效代理时仍按代理规则办理。统一成功或均不生效。
- 所有 reason 必填，最长 200 字。自动路由避免自审。设置明确人员后若自审或四级人员冲突则拦截提交。

## 生效范围与交接

| 操作 | 对新申请的影响 | 对已提交单据的影响 |
| --- | --- | --- |
| [导入人员](staff-import.md) | 新启用账号可参加自动匹配，可指定为审批人 | 现有分派不变 |
| 调整审批人 | 报账和请假在提交或退回重提时分派，收费报修按每次报价分派 | 不追溯，销假沿用该请假的负责人 |
| 临时代理 | 按业务部门、原负责人、级别匹配 | 在指定时段切换未办节点，到期或撤销时恢复。若代理人是申请人或同一报账其他节点的审批人，该单仍归原负责人 |
| 在途交接 | 不改变部门配置 | 报账可选当前及后续节点，请假可选待审、已批待销假及销假中，报修可选报价待审及其挂起状态。历史审批记录不变 |

库内按 UTC 保存代理时段，接口按北京时间读写。数据库在鉴权时直接判断有效期，后台每 5 秒检查待办提醒的接收人是否需要切换。代理人实际签署的报账归入其已处理列表。请假和报修仅在相应待审状态授予代理权限，审批结束后从业务事件及管理中心记录核查办理人。

停用、调岗或移除角色前，先更新指定审批人，撤销相关有效及计划中的代理，交接剩余在途节点。系统对不再符合岗位要求的变更返回 409。组织管理员只能查看审批分派所需的单号、人员、部门、阶段与变更记录，管理身份不授予查阅报账原件或代签权限。

数据结构见 [020_approval_center.sql](../infra/mysql/init/020_approval_center.sql)。API 定义见 [OpenAPI](campus-api.openapi.json)。复测步骤见[验收记录](../output/组织审批联调/验收记录.md)。
