# 外协维修服务号

## 使用步骤

1. 后勤在维修名册核对外协账号、公司、联系人、电话和合同截止日，启用有效账号。校外维修人员使用分配给本人的外协账号登录。
2. 在维修页面打开「绑定服务号」。使用本人微信打开本次授权链接，按学校说明关注服务号。回调页面显示 8 位确认码。
3. 返回**发起授权的同一浏览器或小程序会话**，填入确认码和外协账号密码，确认绑定。请勿转发链接、截图、确认码或密码。确认码超时或切换会话后重新发起。
4. 从服务号打开工单后，仍需在小程序登录有权限的外协账号。带派单代次的链接只用于定位工单。接受、拒接、报价、反馈和完工沿用[报修权限与操作](repairs.md)。
5. 更换服务号微信身份前先解绑。该操作会停止旧服务号的后续投递，保留校园账号、小程序登录绑定及站内待办。改派、撤销名册授权或禁用账号时重新校验工单可见性。

## 后端配置

服务号网页授权、模板消息和[小程序身份及订阅](wechat.md)分别管理。前两项默认关闭，未配置时工单仍有站内待办。学校需核实服务号的网页授权及模板使用资格、网页授权域名、服务端访问微信 API 的出口限制，以及与实际发布小程序的关联状态。真实送达需要使用学校授权的测试账号和真机验收。

| Java 环境变量 | 作用 |
| --- | --- |
| `CAMPUS_OFFICIAL_APP_ID` | 学校服务号 AppID，须与小程序不同 |
| `CAMPUS_OFFICIAL_SECRET` | 服务号密钥，仅注入服务端运行环境 |
| `CAMPUS_OFFICIAL_CALLBACK` | 固定 HTTPS 完整地址，路径为 `/api/v1/auth/repair-official/callback`，不带查询参数或片段 |
| `CAMPUS_OFFICIAL_TEMPLATE` | 审核通过且适合派单及催办用途的服务号模板 ID |
| `CAMPUS_OFFICIAL_TITLE` | 标题字段编号，默认 `thing1` |
| `CAMPUS_OFFICIAL_TIME` | 事件时间字段编号，默认 `time2`，使用北京时间 |
| `CAMPUS_WECHAT_APP_ID` | 绑定跳转的小程序 AppID，和小程序构建目标相同 |

当前提供两项模板数据，标题为“维修派单”“维修待办”或“维修催办”，另有事件时间。若校方模板要求其他字段或关键字，应先核对模板用途并适配 [RepairOfficialGateway](../apps/api/src/main/java/cn/campus/office/platform/RepairOfficialGateway.java)。模板不包含地点、姓名、电话、故障详情或报价。小程序页面路径为 `pages/repair/index?id={工单ID}&assignment={派单版本}`。

部署时将回调路径反向代理至 Java 服务，禁用该路径的查询串日志、页面缓存和第三方分析代码。密钥、授权链接、微信 code、OpenID、token 和确认码均不得写入客户端构建配置、联调日志或工单备注。配置状态仅反映本地参数。未完成学校微信平台的实际审核、关联与投递验收前，不能据此认定真机可达。

## 接口及状态

基址为 `/api/v1`。除服务号网页授权回调外均要求有效校园会话。仅外协账号可访问本人服务号设置。

| 方法及路径 | 请求和返回 |
| --- | --- |
| GET `/repairs/official` | 返回 `{enabled,eligible,bound,boundAt}`。分别表示通道已配置、当前名册有效、存在绑定和绑定时间。 |
| POST `/repairs/official/start` | 传 `{}`，返回 `{url,expiresAt}`。仅已启用且签约有效的未绑定人员可发起，5 分钟有效，重发使上一次授权失效。 |
| GET `/auth/repair-official/callback` | 微信回传一次性 `state` 和 `code`。仅在服务端用 `snsapi_base` 授权交换所属服务号的身份。返回禁止缓存的 HTML 确认页，无法直接登录或完成绑定。 |
| POST `/repairs/official/confirm` | 传 `{password,verifyCode}`，确认码为 8 位数字字符串，保留前导零。校验同一会话、账号、名册代次、有效期及校园密码，返回当前状态。5 次确认码匹配失败后须重新发起。 |
| POST `/repairs/official/unbind` | 传 `{password}`，只解除本人服务号绑定并返回状态。 |
| GET `/repairs/{id}?assignment={派单版本}` | 复核当前登录人、工单归属、派单版本、当前名册和本次派单的服务号绑定。改派或拒接后旧链接无权打开工单。 |

授权记录仅临时保存短期身份、一次性请求摘要、会话摘要和确认码加盐散列。回调先原子占用授权，再向微信交换身份，重放请求不会再次交换。确认时以 AppID 与 OpenID、学校与人员两组唯一键防止重复绑定。主动停用名册、改换公司、停用外协账号、修改角色或管理员重置密码会撤销绑定。合同过期后停止派单与投递。

## 消息处理与试点验收

- 服务号队列和站内待办在同一业务事务登记。相同学校、工单、派单代次及事件只记一条，未配置或未绑定时记录 `inbox`，以后绑定不会补发历史消息。小程序订阅配额独立。
- `queued` 表示待发，`sending` 表示已记录一次发送尝试，`sent` 仅表示微信接口受理。发出前复核工单版本、派单人、待办动作及有效绑定，变更后转为 `skipped`。服务号消息的目标始终是创建该条记录时绑定的微信。
- `retry` 仅适用于获取接口凭据失败、凭据失效或微信明确返回系统繁忙，间隔约 2 秒和 15 秒，最多尝试 3 次。明确拒收或未关注记录为 `denied`，其余确定失败为 `failed`。发送结果缺失、网络中断或发送中进程意外退出会转为 `unknown`，不自动重发该事件。后勤应人工确认并决定是否改派。
- 后勤应以实际接单记录为准。分别核对同一人的派单、催办、接单停催、退回重报、返工、新公司启用与旧链接拒绝访问。另测初次登录、用户取关、授权失效、服务号解绑和无权微信打开链接。
- 本地联调由测试类 [WxPilot](../apps/api/src/test/java/cn/campus/office/platform/WxPilot.java) 与 [隔离脚本](../scripts/repair-partner-check.mjs) 使用回环地址模拟微信。实现复用已有 [WxGateway](../apps/api/src/main/java/cn/campus/office/platform/WxGateway.java) 的 HTTP、令牌与错误处理，接口路径及模板字段参考项目内 [WxJava MP 源码清单](../vendor/wxjava/sources.json) 所列的 WxMpApiUrl、WxMpTemplateMessageGsonAdapter 和 WxMpErrorMsgEnum。
