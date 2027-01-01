# 微信登录、校园账号绑定和订阅消息

校外维修人员可另行[绑定服务号](repair-official.md)。服务号的 OpenID、网页授权和模板队列独立管理。小程序的校园登录、订阅额度及站内待办沿用本文流程。

前缀 /api/v1，沿用登录会话、Bearer 及权限校验。所有时间为 UTC ISO 字符串。微信身份只由服务端向微信换取，客户端不得提供 openid。校园账号密码登录一直可用。

```ts
type Kind = 'todo'|'progress'
type WxConfig = {enabled:boolean,templates:{kind:Kind,templateId:string}[]}
type WxStatus = WxConfig & {bound:boolean,boundAt:string|null,subscriptions:{kind:Kind,remaining:number,decision:'accept'|'reject'|'ban'|'filter'|'off'|'none',updatedAt:string|null}[]}
type Module = 'claim'|'leave'|'repair'|'booking'|'announcement'|'meeting'|'followup'|'food'|'meal'|'purchase'|'travel'
type Delivery = 'inbox'|'queued'|'sending'|'retry'|'sent'|'failed'|'skipped'|'unknown'
type WxMessage = {id:number,module:Module,objectId:number,kind:Kind,title:string,summary:string,createdAt:string,readAt:string|null,delivery:Delivery,openable:boolean,paymentBatchId:number|null}
type Messages = {unread:number,items:WxMessage[]}
type WxOverview = {enabled:boolean,bound:number,counts:Record<Delivery,number>,modules:{module:Module,total:number,sent:number,failed:number}[]}
```

- 公开 GET /auth/wechat/config 返回 WxConfig，enabled 表示已配置微信登录；无对应模板则不提供授权按钮。公开 POST /auth/wechat/login 传 {code}，微信已绑定时返回现有 {token,user}，未绑定返回 409 引导先用校园账号登录、在「我的」中绑定。无配置 503。
- 已登录 GET /auth/wechat 返回 WxStatus。POST /auth/wechat/bind 传 {code,password} 复核本人当前校园密码，返回 WxStatus。POST /auth/wechat/unbind 传 {password}，成功返回 {ok:true}，所有会话退出。密码错误 400，连续失败可 429。绑定冲突 409。绑定不等于授权。
- 已登录 POST /auth/wechat/subscribe 传 {requestId,code,decisions:{todo?:string,progress?:string}}，每项值 accept、reject、ban 或 filter，至少一项。requestId 12–64 英数字或下划线短横线。用户点击后先调 wx.requestSubscribeMessage，再取新 wx.login code 复核同一微信身份；按模板映射结果。一次性订阅每次接受记 1 次本地可用数，拒绝或停用清空对应剩余。POST /auth/wechat/disable 传 {kind} 停用本系统对应类别。两者返回 WxStatus。偏好与可用数是本地记录，最终发送以微信为准。
- 已登录 GET /messages 返回 Messages（本人最近 100 条，含站内兜底）。POST /messages/{id}/read 传 {} 返回 WxMessage 并标已读。打开前重验 openable，false 仅查看历史。可打开的消息若带有非空 paymentBatchId，按下文的付款批次权限处理，其余按 module 和 objectId 进入本人可读原单。原报账、通知铃铛计数保持原样，业务消息独立展示。微信推送落地路径 pages/messages/index?id=消息id，未登录时引导登录后继续，必须再次校验本人权限。管理员 GET /admin/wechat/overview 返回 WxOverview（仅 super_admin）。
- [校园食安](food.md)按在岗职责发送待办和超时提醒，提交人收到进度消息。消息正文只用固定短语。退回、办结或调岗后进入旧消息会重新核验权限。
- [采购对账](purchases.md)使用 purchase 通知当前办理人和申请人。过期版本的待办失效，查看原单时按现有岗位校验。
- [差旅与借款](travel.md)使用 travel 提醒当前办理人，申请人没有待办时接收进度。发起本次操作的人不收到自己的事件提醒。待办仅对最新版本和当前处理人有效，进度入口限申请人。
- [陪餐管理](meals.md)使用 meal 发送排班、当日待办、手动催交及超时督办。换人、取消和填报后原待办失效。异常工单后续使用 food 通知。
- delivery 中 inbox 表示仅站内，queued 排队，sending 投递中，retry 待重试，sent 微信接口已受理，failed 失败，skipped 停止投递，unknown 回执不确定。只对授权后新产生的消息排队。

## 账号和授权

首次使用时在小程序以校园账号登录，从「我的 → 微信绑定与订阅」复核本人的校园密码。绑定成功后可以用微信登录，再按需要点击「待办提醒」或「业务进度」。登录、绑定或订阅用的凭证由微信生成，每次重新获取。H5 和 Web 可查看消息、关闭推送和解绑，绑定和请求订阅由微信小程序完成。

同一校园账号只允许绑定一个微信，同一小程序内的微信身份只允许绑定一个校园账号。变更微信须先解绑。服务端仅接收临时 code，向微信换取身份，绑定表以 AppID 和 OpenID 联合唯一。未绑定不会自动创建用户。停用账号、管理员重置密码、主动解绑都会删除原绑定和订阅记录，撤销校园会话。管理员只改权限时按现有机制注销会话，后续登录重新加载权限。更换学校小程序 AppID 后应解除旧绑定并重绑。

## 真机联调配置

默认不启用外部投递。Java 在启动时读取下表环境变量。仅在校方授权的测试环境注入，密钥不要写进源码、Vite 环境变量、命令行参数、截图或联调日志。

| Java 服务环境变量 | 含义 |
| --- | --- |
| `CAMPUS_WECHAT_APP_ID` | 与构建目标相同的小程序 AppID |
| `CAMPUS_WECHAT_SECRET` | 仅在服务端使用的 AppSecret |
| `CAMPUS_WECHAT_STATE` | 体验版填 `trial`，开发版填 `developer`，默认正式版 `formal` |
| `CAMPUS_WECHAT_TODO_TEMPLATE` | 待办类一次性订阅模板 ID |
| `CAMPUS_WECHAT_PROGRESS_TEMPLATE` | 进度类一次性订阅模板 ID，须与待办模板不同 |
| `CAMPUS_WECHAT_TODO_TITLE`、`CAMPUS_WECHAT_TODO_SUMMARY`、`CAMPUS_WECHAT_TODO_TIME` | 待办模板的标题、摘要、可选事件时间字段 |
| `CAMPUS_WECHAT_PROGRESS_TITLE`、`CAMPUS_WECHAT_PROGRESS_SUMMARY`、`CAMPUS_WECHAT_PROGRESS_TIME` | 进度模板的标题、摘要、可选事件时间字段 |

当前适配两个不同的 `thingN` 字段，默认 `thing1` 和 `thing2`，时间字段默认不传，需要时填 `timeN`（如 `time3`），时间按北京时间显示。应按照校方选定模板的用途、关键字和字段编号配置。缺少某类模板时该类只写站内。字段类型不匹配或还有其他必填项时需先扩展 [WxGateway](../apps/api/src/main/java/cn/campus/office/platform/WxGateway.java) 再联调。配置状态只反映本地配置，微信接口实际校验密钥、模板和用户授权。

试点真机在 `apps/miniapp/.env.device.local` 设置公开的 `VITE_CAMPUS_WECHAT_APP_ID` 和 `VITE_CAMPUS_API_BASE_URL`（HTTPS 服务根地址，不含 `/api/v1`）。在该目录执行 `npm.cmd run build:device` 和 `npm.cmd run check:device` 后导入 `dist/device/mp-weixin`。学校需配置可从真机访问的测试域名、证书和小程序 request、uploadFile、downloadFile 合法域名，服务端需能访问 `api.weixin.qq.com`。不要公开本地演示库或将演示账号用于正式环境。

## 触发点与权限

| 业务 | 提醒对象及动作 |
| --- | --- |
| 报账 | 逐级通知当前审批人，退回通知经办人修改，每级通过和归档通知经办人 |
| 付款办理 | 人工组批提醒校领导或当前有效代理审批，退回告知制单财务。审批通过或简易模式自动派单后提醒指定出纳，付款登记成功提醒补回单，回单上传后提醒有记账权限的制单财务。申请冲正提醒复核人，驳回后按当前可办步骤提醒 |
| 付款结果 | 出纳登记成功或失败、会计入账、冲正通过，分别向原报账教师发送业务进度。以原单最新状态和实际银行记录为准 |
| 请假 | 申请、重提和销假报告提醒当前审批人。分级审批通过后通知下一岗位并告知申请人进度。退回、批复和销假确认通知申请人 |
| 报修 | 待派工通知行政人员，派工通知有效维修人员，报价通知部门负责人，进展与验收通知申请人。改派、服务合同和账号状态会影响可访问性 |
| 场馆 | 申请、重提通知行政人员，审批结果、行政取消和关联会议通知申请人 |
| 行政通知 | 发布按接收名单通知，催办只通知选中的未回执收件人 |
| 会议 | 发布按参会名单提醒签到，会议换址或发布纪要通知参会人 |
| 纪要任务 followup | 分派、催办和退回提醒责任人，反馈通知发布人验收，逾期通知双方，验收后通知责任人。入口受当前分派及任务版本约束 |

- 业务事务内写站内消息。按收件人、业务类型、原单和事件去重，名单批量入库。不扫描既有业务补发。待办完成、通知已回执、会议签到截止或失去权限后，历史提醒仍可查，已失效的入口不会继续跳转。
- 每次接受一次性模板增加一次本地估计额度。授权结果来自前端回调，服务端核对当前微信身份，无法独立证明用户已在微信接受。最终可用次数由微信决定。已读、关闭推送和解绑会停止尚可撤销的投递，无法撤回已提交微信的请求。关闭只影响本系统。
- 后台每秒取最多 30 条，按绑定和消息加锁，重新核对授权及原单权限。首次投递预扣一次本地额度，重试不再扣次。获取令牌失败、令牌明确失效或系统繁忙最多重试两次，约 2 秒及 15 秒后重试。拒收码 43101 清理旧授权余额。超时、非正常 HTTP 响应、发送中断超过两分钟等结果不明的情况保留站内记录，不自动重复投递。预扣后保守计数，失败或结果不明不自动增加本地余额。
- 微信只收到固定短文案、目标微信标识和消息页路径。原始通知、金额、事由、附件、审批意见和人员姓名不写入推送文案。标准接口不返回 OpenID、AppSecret 或 session_key。保护数据库中的身份映射，关闭包含请求 URL 和报文的 HTTP 调试日志。
- 原审批待办和铃铛的统计规则保持不变。打开消息只标记消息已读，原业务仍需用户完成审批、回执或签到。

## 付款提醒的入口与隐私

1. 在小程序「我的 → 微信绑定与订阅」按需点「授权一次」。办理人订阅「待办提醒」，教师订阅「业务进度」。学校未配置模板、本人未授权或可用次数用完时，请从「我的 → 业务消息」查看站内记录。
2. 付款消息沿用 `module=claim`，`objectId` 为报账版本编号。办理人消息在打开时重新校验预算模块、批次分工和当前版本，只有仍可办理或查看的批次消息返回非空 `paymentBatchId`。Web「业务消息 → 查看付款批次」进入批次。小程序只提示回电脑办理，不能凭出纳待办打开教师报账原件。出纳也可在「付款与入账 → 我的出纳待办」查看待登记和待上传回单事项。
3. 教师结果消息的 `paymentBatchId` 为空，点击进入本人原报账版本，查看[付款进度](payments.md)。同一报账版本有更新结果时，旧结果保留在站内，尚能取消的旧推送停止投递。办理人的旧待办随办理步骤、权限或版本变化失效。
4. 提醒文案仅写办理动作或结果，不含姓名、金额、单号、银行流水号、回单内容、审批意见或失败原因。订阅消息不授予财务权限。点击、已读、收到「报账已付款」都不会发起转账。出纳须在银行渠道核实实际结果，再回 Web 登记。

## 真机验收顺序

1. 在授权的体验环境用两位测试人员分别完成首绑、微信登录。用第二个校园账号尝试绑定同一个微信，应被拒绝。
2. 申请人授权进度，审批人授权待办。提交请假，核对审批人微信收到的文案和跳转。登录后批准，检查申请人的进度消息。授权后每次只测试一条，多次提醒需分别授权。
3. 依上表逐项复测。至少一次从完全关闭的小程序打开提醒，再用无权账号登录，核对无原单泄露。检查登录过期、拒绝、关闭、额度耗尽和解绑后的行为。
4. 从 Web 超级管理员「微信与消息 → 投递统计」对照站内记录、微信受理结果和真机实际展示。投递统计不代表真机送达。正式切换前核对学校数据保留要求、容量、密钥托管和业务模板适用范围。
