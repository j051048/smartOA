# 校园办公接口 v1

路径前缀版本与应用版本分别管理。接口和请求体按[OpenAPI 定义](campus-api.openapi.json)核对，数据结构参考[版本基线](../version-baseline.json)。请同时查阅[差旅借款](travel.md)、[付款与入账](payments.md)、[档案证据](archive-evidence.md)、[商业授权](commercial.md)与[客户服务](company-service.md)。

[新校开通](school-onboarding.md)说明管理员试办检查、风险交接及[后台维护](maintenance.md)的权限和验收入口。

[双端审批与手机行政](mobile-approval.md)说明审批摘要、签收标注页、财务跟进、通知催办和现场签到。

[事前采购与食堂批次对账](purchases.md)覆盖预算预占、合同核对、逐批验收、合票或分票报账、退回恢复和归档核销。

[智能体与积分](agents.md)包含服务目录、调用与结果、失败退还、月额度及三维用量统计。

[食安岗位与陪餐管理](meals.md)按食堂配置在岗人员、代理和排班。陪餐异常沿用[食堂安全](food.md)的核实、整改和独立验收流程。

[财务审核闭环](finance-clearance.md)按提交时的制度版本核对签收单、处理错分合同和重要风险，二审后跟踪延迟返回的识别结果。退回重提保留补正说明及版本差异。

[材料即时预审](material-previews.md)支持在报账上传后核对合同、发票与签收单，查看原文标注，保存经办人修正，提交时复用合格的识别数据。预审返回逐字段扫描建议，采纳后沿用云草稿接口。财务可查看提交时的核对记录。

[一句话填单](sentence-fill.md)在本机提取报账、报修、请假、会议及场馆预约字段，沿用各业务表单的权限、校验和提交接口。报账与财务复核页面上的[模型建议](ai-gateway.md)由用户主动触发，学校通过[公司网关](company-ai-gateway.md)调用，真机核验见[场景清单](mini-device.md#四个模型场景的真机验收)。

[外协维修服务号](repair-official.md)支持名册校验、网页授权、本人确认、模板投递和小程序工单跳转。[维修进度和超时跟进](repairs.md)沿用原工单、站内消息和报账审批。

[教职工导入](staff-import.md)与[审批配置中心](approval-center.md)提供 Excel 模板、预检与批量新增、部门默认审批人、条件分档、会签配置、临时代理和在途交接，限超级管理员。报账、请假、销假及收费报修报价复用分派规则。

[跨端报账草稿](claim-drafts.md)支持未完成表单、上传材料、版本冲突检查、续填和退回补件。正式提交沿用报账审批和预算规则。

[微信登录与业务消息](wechat.md)覆盖六类业务，微信订阅与校园待办、回执及签到状态独立。

[场馆管理与预约](venues.md)支持按周开放、按日查空闲、跨日连续预约、行政审批、取消释放和会议关联。与会议共用场馆占用记录。

[会议管理与扫码签到](meetings.md)沿用通知名册和发布人权限。发布人出示临时签到码并查询出勤，参会人员只能查看本人参会记录并在规定时段内签到。

[行政通知与回执](announcements.md)支持发布、阅读、回执、催办和 Excel 导出。收件名单在发布时固定，发布人可查本人发布的统计与明细。原报账通知的「全部已读」只处理报账。

[请假与考勤](leaves.md)由教师发起，先经部门负责人，达到学校配置门槛时追加分管领导与校领导审批。只向本人展示相撞的个人日程，审批和销假状态同步到工作台及个人日历。

[校园报修与维保](repairs.md)提供派单、费用审批、验收和转报账。维修来源的 POST /claims 另传 repairId，退回补件时沿用。Claim 增加 repair 字段，普通报账返回 null。只有当前原单可访问的审批人或申请人可通过报账查询关联凭据。

[统一工作台与个人日程](workbench.md)提供当前账号的待审批事项、本人最新申请和日程。报账行沿用既有详情与审批接口。

[预算控制与经费管理](budgets.md)提供年度计划、项目选项、经费流水和审批结算。报账前应同时读取材料预检和本部门的预算选项。

[AI 风控管理中心](risk-center.md)提供风险看板、检索、人工反馈、规则版本和在线阈值。报账提交时由后端自动关联生效版本。

[图文财务复核](voucher-review.md)提供发票与签收单原文页、字段修正、整单试算及审核报告下载。财务复核与审批决定分别记录。

[材料联合审核](joint-review.md)结合历史清单、票据、合同专审、采购审批单和会议纪要，核对缺件、金额、日期和交易主体。原件与意见仅向有单据访问权的财务人员开放。

所有路径前缀 `/api/v1`。除状态、账号登录、微信登录配置与登录、服务号网页授权回调外，业务接口须携带请求头 `Authorization: Bearer <token>`。常规接口成功返回 HTTP 200 与 JSON 对象或数组，附件下载、合同原文页和财务导出返回二进制。详见 [OpenAPI](campus-api.openapi.json)、[材料版本、台账导出和站内通知](phase2.md)、[票据识别](finance-review.md)和[合同风险复核](contract-review.md)。

- POST /auth/login {username,password} → {token,user}。学校模式可能先返回[改密或动态码要求](account-security.md)，须带齐要求的字段重新提交，完成前无会话。GET /auth/me → User。POST /auth/logout {} → {ok:true}。POST /auth/password {currentPassword,newPassword} → {ok:true}，成功需重新登录。
- User = {id:number,username:string,name:string,unitId:number,unitName:string,roles:string[],enabled:boolean}。teacher 可报账，department_head 与 supervising_leader 分别负责本部门一审和指定部门三审，自动匹配三审仍限本部门，finance 与 school_leader 分别负责全校的二审与第四级审批。提交时排除本人和停用人员，保留已指定的审批人，其余节点先排除会签人，再按用户编号升序寻找可完成实际路径且互不重复的审批人。administrator 读取部门目录，super_admin 管理用户、部门及权限。两者可派单和管理维保名册。repairer、vendor 为独立维修身份，不能兼任其他角色。两个管理角色都不能兼任业务角色或读取财务单据。
- GET /admin/directory → {units:Unit[],users:User[]}。行政管理员收到空 users。Unit = {id:number,name:string,parentId:number|null,code:string}。以下写操作只允许超级管理员。POST /admin/units {code,name,parentId}、PUT /admin/units/{id} {name,parentId} → Unit。根部门不可编辑。POST /admin/users {username,name,password,unitId,roles,enabled}、PUT /admin/users/{id} {name,unitId,roles,enabled,password?} → User，password 省略则不重置。不可编辑本人、其他超管或授予超级管理员。用户名和部门编号 3-32 位英文字母数字下划线或短横线。姓名 1-60、部门名 1-80 字符。密码 10-64 位最多 72 字节。至少一种角色。人员修改会撤销其已有会话，若变更使在途审批缺岗则返回 409。
- POST /attachments multipart/form-data 字段 file，1 个 PDF/JPG/PNG 最大 5 MiB → {id:number,name:string,size:number}。GET /attachments/{id} 鉴权下载。退回后可保留上版附件 id 或补充替换。已关联的 Attachment 另含 code 和 label，表示该版本的材料类别。
- POST /claims {requestId:string,category:string,amountCents:number,title:string,description:string,attachmentIds:number[],materialCodes:string[],ruleVersion:number,previousId?:number,budgetYear?:number,budgetVersion?:number,projectCode?:string} → Claim，首次省略 previousId，退回重提传退回的最新版本 id。requestId 客户端生成 12-64 位字母数字下划线短横线，重试同请求防重。沿用 5 类与正整数分。title 1-100 字，description 1-1000 字。材料取当前预检版本，与 1 至 8 个附件一一对应。预算启用时须同时提交当年年度、预算版本和本部门项目编码。预检本身不授权提交。仅初始 V1 允许同时省略 ruleVersion 和 materialCodes。
- GET /claims?scope=mine|pending|processed|archive → Claim[]。mine 本人最新版本，pending 当前有权限待处理，processed 本人已处理过的各版本，archive 仅已归档（申请人、经办审批人及财务可看）。GET /claims/{id} → Claim。POST /claims/{id}/decisions {stage:number,decision:'approved'|'rejected',opinion:string,version?:number} → Claim，传入 flow.version。条件规则和多人签署均要求版本。审批意见最多 500 字，退回必填，终审通过自动归档。所有列表包含附件、历史记录。
- Claim = {id:number,claimNo:string,revision:number,submitterId:number,submitterName:string,unitName:string,category:string,amountCents:number,title:string,description:string,state:'in_review'|'rejected'|'archived',stage:number,createdAt:string,archivedAt:string|null,archiveNo:string|null,canDecide:boolean,canResubmit:boolean,attachments:Attachment[],records:RecordItem[],ruleVersion:number,policyName:string,budget:Funding|null,flow:ClaimFlow}。流程、加签及其可见范围见[审批配置中心](approval-center.md)。stage 1-4 依次部门、财务、分管、校领导。时间均 ISO 8601 UTC，客户端转本地。RecordItem = {revision:number,stage:number,decision:'approved'|'rejected',opinion:string,actorName:string,decidedAt:string,kind:'primary'|'co'|'added'}，包含此前各版本意见，按版本和节点升序。
