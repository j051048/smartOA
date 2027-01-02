# 知行校园源码文档总览

新成员先读[源码交接与首次启动](contracts/source-handoff.md)。新校安装看[Linux 交付](contracts/linux-delivery.md)，公司端签约与出包看[学校专属交付包](contracts/company-school-package.md)。

私人服务器联调从[四场景 SSH 试跑](contracts/company-coolify.md)开始。公司员工登录、设备审批和切换回退见[正式生产环境部署说明指南](正式生产环境部署说明指南.md)。本机验证与现场待验项见[联调包验收记录](output/公司网关Coolify/验收记录.md)。

应用 1.0.0-rc.4.3，接口 0.50.0（210 条路径），学校数据库 050（149 张业务表、8 个视图、1394 个业务列）。[版本基线](version-baseline.json)与[接口定义](contracts/campus-api.openapi.json)可直接比对。

收录 94 份现行项目文档、82 份历史与参考资料、29 份上游说明，另含本索引。路线与命令以现行文档为准。历史报告中的路径、旧版本号与当次测试数量按原样留存。

在源码根目录运行 `node scripts/markdown-audit.mjs` 复核。增删文档或修改标题后先用 `node scripts/markdown-audit.mjs --write` 更新本页，再检查差异。工具核对仓库本地链接、标题、迁移清单、锁文件及版本摘要，外链和第三方文档正文不参与。

## 接手源码与操作教程

- [知行校园 · 校园智慧办公](README.md)
- [知行校园 | 一次办公用品采购的报账演示](contracts/customer-demo.md)
- [学校管理员使用手册](contracts/guide-admin.md)
- [公司运维手册](contracts/guide-ops.md)
- [教师操作教程](contracts/guide-teacher.md)
- [知行校园源码交接与首次启动](contracts/source-handoff.md)
- [正式生产环境部署说明指南](正式生产环境部署说明指南.md)

## 首校交付与升级

- [商业交付与学校验收](contracts/commercial-delivery.md)
- [公司后台生成学校专属离线包](contracts/company-school-package.md)
- [校园智慧办公容器交付](contracts/container-deployment.md)
- [Linux 一键交付与现场验收](contracts/linux-delivery.md)
- [跨主机离线灾备验收](contracts/linux-dr.md)
- [Linux 新校主机和 MySQL 准备](contracts/linux-host.md)
- [在独立 Ubuntu 24.04 中演练学校交付](contracts/linux-lab.md)
- [OCR 镜像复用与构建超时排查](contracts/linux-ocr-image.md)
- [固定 WSL 发布前验收](contracts/linux-release-lab.md)
- [校园 OA 本机试点验收与发布演练](contracts/pilot-deployment.md)
- [RC4.3 升级与回退](contracts/rc4.3-delivery.md)
- [学校数据库迁移](contracts/schema-migrations.md)
- [Windows 独立学校部署与离线验收](contracts/school-deployment.md)
- [学校部署主机离线预检](contracts/school-host-check.md)
- [标准化安装说明](contracts/school-install.md)
- [新校开通与首单试办](contracts/school-onboarding.md)
- [单校离线安装、升级和回退](contracts/school-release.md)
- [Coolify 部署手册（独立 Dockerfile 资源）](deploy/coolify.md)

## 维护、备份和访问控制

- [校园账号与管理员验证](contracts/account-security.md)
- [归档存储与大文件下载验收](contracts/archive-storage.md)
- [Windows 试点数据库备份和恢复](contracts/backup.md)
- [微信小程序真机模式离线构建演练](contracts/device-rehearsal.md)
- [后台维护与预约自动更新](contracts/maintenance.md)
- [微信小程序试点兼容性与真机验收](contracts/mini-device.md)
- [运行监测与告警](contracts/runtime-health.md)
- [单校 HTTPS 与备份恢复](contracts/school-operations.md)
- [校端运维客户端](contracts/school-remote.md)

## 公司运营、授权和计费

- [学校管理控制台和 AI 积分试算](contracts/admin-console.md)
- [学校授权与积分充值](contracts/commercial.md)
- [公司统一 AI 服务网关与商业计费](contracts/company-ai-gateway.md)
- [在私人 Coolify 上联调学校 OA、公司 AI 网关和 DeepSeek](contracts/company-coolify.md)
- [知行校园公司运营中心 · 独立部署与恢复](contracts/company-deployment.md)
- [公司 AI 网关联调验收](contracts/company-gateway-probe.md)
- [公司运营中心 · 客户隔离复验](contracts/company-isolation.md)
- [首校上线验收单](contracts/company-launch.md)
- [公司运营中心登录保护与设备恢复](contracts/company-mfa.md)
- [知行校园 · 公司运营中心](contracts/company-operations.md)
- [公司运营中心 · 异机灾备与切换演练](contracts/company-recovery.md)
- [公司远程运维与客户服务](contracts/company-remote.md)
- [知行校园 · 客户服务与经营看板](contracts/company-service.md)
- [公司内部企业微信告警](contracts/company-wecom.md)
- [学校积分月结与库外对账](contracts/statement.md)
- [个人 Coolify 试跑与微信四场景验收](output/公司网关Coolify/个人Coolify服务器-AI全场景试跑与Tailscale教程.md)

## 财务、采购与审批

- [审批配置中心](contracts/approval-center.md)
- [电子档案与历史重印](contracts/archive-evidence.md)
- [预算控制与经费管理](contracts/budgets.md)
- [报账云草稿与跨端续填](contracts/claim-drafts.md)
- [正式报账的财务复核](contracts/finance-clearance.md)
- [报账智能财务复核](contracts/finance-review.md)
- [报账材料联合审核](contracts/joint-review.md)
- [上传即时预审](contracts/material-previews.md)
- [付款与入账](contracts/payments.md)
- [事前采购、食堂批次对账与物资库存](contracts/purchases.md)
- [教职工 Excel 批量导入](contracts/staff-import.md)
- [差旅报销与借款冲销](contracts/travel.md)
- [图文财务复核](contracts/voucher-review.md)
- [Web 集中审核与批量办理](contracts/web-review.md)

## 智能审核、模型和积分

- [AI 智能体中心与用量管理](contracts/agents.md)
- [智能审核与统一模型接入](contracts/ai-gateway.md)
- [合同复核协议](contracts/contract-review.md)
- [AI 模型配置与运营管理](contracts/model-center.md)
- [AI 审核质量评测与持续优化](contracts/model-quality.md)
- [AI 风控管理中心](contracts/risk-center.md)
- [一句话填单](contracts/sentence-fill.md)

## 校园日常业务与双端接口

- [行政通知与主动回执](contracts/announcements.md)
- [校园食安](contracts/food.md)
- [请假、销假与考勤](contracts/leaves.md)
- [食安岗位与陪餐管理](contracts/meals.md)
- [会议管理、扫码签到与纪要督办](contracts/meetings.md)
- [双端报账审批与手机行政操作](contracts/mobile-approval.md)
- [校园办公接口 v1](contracts/office.md)
- [材料、台账和站内通知接口](contracts/phase2.md)
- [外协维修服务号](contracts/repair-official.md)
- [报修与维保](contracts/repairs.md)
- [教师报账与学校交付](contracts/teacher-delivery.md)
- [场馆预约与会议联动](contracts/venues.md)
- [微信登录、校园账号绑定和订阅消息](contracts/wechat.md)
- [工作台与个人日程](contracts/workbench.md)

## 开发和测试工具

- [校园智慧办公 · 微信小程序](apps/miniapp/README.md)
- [校园智慧办公 Web](apps/web/README.md)
- [Windows 本机 MySQL](infra/MYSQL-WINDOWS.md)
- [数据库与缓存](infra/README.md)
- [校园智慧办公 · 质量保障（QA）](qa/README.md)
- [可选的内部文字识别服务](services/paddle_ocr/README.md)
- [校园 OCR 模型准备](services/paddle_ocr/校园模型准备.md)
- [校园报账本地 OCR](services/risk/OCR.md)
- [校园风险复核服务](services/risk/README.md)

## 历次验收证据

仅代表各次验证所用的版本和环境。缺少本地日志或构建目录时按源码交接手册重新验收。

- [Admin管理控制台](output/Admin管理控制台/验收记录.md)
- [P0-P1性能与教师体验验收](output/P0-P1性能与教师体验验收/验收记录.md)
- [P2终审与高频操作验收](output/P2终审与高频操作验收/验收记录.md)
- [P3-P4智能审核与商业验收](output/P3-P4智能审核与商业验收/验收记录.md)
- [RC1正式交付](output/RC1正式交付/验收记录.md)
- [Web集中审核](output/Web集中审核/验收记录.md)
- [上线前性能验收](output/上线前性能验收/验收记录.md)
- [产品体验精修验收](output/产品体验精修验收/验收记录.md)
- [会议签到联调](output/会议签到联调/验收记录.md)
- [会议纪要与督办](output/会议纪要与督办/验收记录.md)
- [公司AI网关与商业计费](output/公司AI网关与商业计费/验收记录.md)
- [公司商业运营后台](output/公司商业运营后台/验收记录.md)
- [公司网关Coolify](output/公司网关Coolify/验收记录.md)
- [公司运营中心V2](output/公司运营中心V2/验收记录.md)
- [制度核定与必经岗位](output/制度核定与必经岗位/验收记录.md)
- [商业上线安全与首校验收](output/商业上线安全与首校验收/验收记录.md)　含 2 处交接包外的原始引用
- [商业交付V10](output/商业交付V10/验收记录.md)
- [商业交付V11](output/商业交付V11/验收记录.md)
- [商业交付V9](output/商业交付V9/验收记录.md)
- [商业交付自动化](output/商业交付自动化/验收记录.md)
- [商业授权与标准化交付](output/商业授权与标准化交付/验收记录.md)
- [场馆预约联调](output/场馆预约联调/验收记录.md)
- [外协维修服务号联调](output/外协维修服务号联调/验收记录.md)
- [审核质量评测](output/审核质量评测/验收记录.md)
- [客户自助服务与经营看板](output/客户自助服务与经营看板/验收记录.md)　含 2 处交接包外的原始引用
- [容器化交付](output/容器化交付/验收记录.md)
- [小程序体验升级](output/小程序体验升级/验收记录.md)
- [工作台升级联调](output/工作台升级联调/验收记录.md)　含 1 处交接包外的原始引用
- [差旅报销与借款](output/差旅报销与借款/验收记录.md)
- [归档付款分派](output/归档付款分派/验收记录.md)
- [微信消息联调](output/微信消息联调/验收记录.md)
- [扫描智能填单联调](output/扫描智能填单联调/验收记录.md)
- [报修维保联调](output/报修维保联调/验收记录.md)
- [教师极简报账](output/教师极简报账/验收记录.md)
- [教师端交付](output/教师端交付/验收记录.md)
- [新校开通联调](output/新校开通联调/验收记录.md)
- [智能体积分联调](output/智能体积分联调/验收记录.md)　含 1 处交接包外的原始引用
- [智能审核增强](output/智能审核增强/验收记录.md)
- [材料即时预审联调](output/材料即时预审联调/验收记录.md)
- [标准化交付与客户演示](output/标准化交付与客户演示/验收记录.md)
- [模型运营中心](output/模型运营中心/验收记录.md)
- [正式制度与财务复核联调](output/正式制度与财务复核联调/验收记录.md)
- [灵活审批联调](output/灵活审批联调/验收记录.md)
- [电子档案与证据快照](output/电子档案与证据快照/验收记录.md)
- [票据补录与多票报账](output/票据补录与多票报账/验收记录.md)
- [移动审批联调](output/移动审批联调/验收记录.md)
- [组织审批联调](output/组织审批联调/验收记录.md)
- [统一工作台联调](output/统一工作台联调/验收记录.md)　含 1 处交接包外的原始引用
- [行政通知联调](output/行政通知联调/验收记录.md)
- [试点上线准备](output/试点上线准备/验收记录.md)
- [请假与考勤](output/请假与考勤/验收记录.md)
- [请假审批联调](output/请假审批联调/验收记录.md)
- [财务支付联调](output/财务支付联调/验收记录.md)
- [跨端报账联调](output/跨端报账联调/验收记录.md)
- [远程运维与客户服务](output/远程运维与客户服务/验收记录.md)
- [采购分摊与库存](output/采购分摊与库存/验收记录.md)
- [采购对账联调](output/采购对账联调/验收记录.md)　含 1 处交接包外的原始引用
- [陪餐管理联调](output/陪餐管理联调/验收记录.md)　含 1 处交接包外的原始引用
- [陪餐轮值联调](output/陪餐轮值联调/验收记录.md)
- [食堂安全联调](output/食堂安全联调/验收记录.md)　含 1 处交接包外的原始引用

## 阶段评审、历史基线与参考资料

早期规划标出的功能状态、个人电脑附件路径和外部项目链接仅供追溯。Nexus 复用来源见[本仓库说明](vendor/nexus/README.md)，当前业务按上方对应模块核实。

- [performance](contracts/performance.md)
- [rc1-delivery](contracts/rc1-delivery.md)
- [rc3-delivery](contracts/rc3-delivery.md)
- [rc4-delivery](contracts/rc4-delivery.md)
- [rc4.1-delivery](contracts/rc4.1-delivery.md)
- [rc4.2-delivery](contracts/rc4.2-delivery.md)
- [Admin后台改版建议与商业化评审](output/Admin后台改版建议与商业化评审.md)　含 2 处交接包外的原始引用
- [Nexus内核复用评估](output/Nexus内核复用评估.md)
- [Nexus双项目复用清单](output/Nexus双项目复用清单.md)　含 29 处交接包外的原始引用
- [产品落地改良方案](output/产品落地改良方案.md)
- [评估与验收建议](output/前端DEMO参考/评估与验收建议.md)　含 1 处交接包外的原始引用
- [后续开发任务清单](output/后续开发任务清单.md)
- [商业化后台与标准化部署优化方案](output/商业化后台与标准化部署优化方案.md)
- [00-演示说明](output/标准化交付与客户演示/客户演示数据/00-演示说明.md)
- [037试点前开发顺序](output/校园OA待办复核/037试点前开发顺序.md)
- [039待办与验收清单](output/校园OA待办复核/039待办与验收清单.md)
- [045开发与验收清单](output/校园OA待办复核/045开发与验收清单.md)
- [开发任务复核](output/校园OA待办复核/开发任务复核.md)　含 9 处交接包外的原始引用
- [说明](output/设计升级演示-v2/说明.md)
- [说明](output/设计升级演示/说明.md)
- [需求对照与开发优先级](output/需求对照与开发优先级.md)　含 7 处交接包外的原始引用
- [改进方案](output/食堂安全一级菜单演示/改进方案.md)

## 上游与参考代码

上游文件保持原版，开发和部署使用本项目脚本。

- [vendor/README.md](vendor/README.md)
- [vendor/nexus/README.md](vendor/nexus/README.md)
- [vendor/ruoyi-vue-pro/README.md](vendor/ruoyi-vue-pro/README.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-common/《芋道 Spring Boot 参数校验 Validation 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-common/《芋道%20Spring%20Boot%20参数校验%20Validation%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-job/《芋道 Spring Boot 定时任务入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-job/《芋道%20Spring%20Boot%20定时任务入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-job/《芋道 Spring Boot 异步任务入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-job/《芋道%20Spring%20Boot%20异步任务入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-monitor/《芋道 Spring Boot 监控工具 Admin 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-monitor/《芋道%20Spring%20Boot%20监控工具%20Admin%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-monitor/《芋道 Spring Boot 监控端点 Actuator 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-monitor/《芋道%20Spring%20Boot%20监控端点%20Actuator%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-monitor/《芋道 Spring Boot 链路追踪 SkyWalking 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-monitor/《芋道%20Spring%20Boot%20链路追踪%20SkyWalking%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-mq/《芋道 Spring Boot 事件机制 Event 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-mq/《芋道%20Spring%20Boot%20事件机制%20Event%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-mq/《芋道 Spring Boot 消息队列 Kafka 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-mq/《芋道%20Spring%20Boot%20消息队列%20Kafka%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-mq/《芋道 Spring Boot 消息队列 RabbitMQ 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-mq/《芋道%20Spring%20Boot%20消息队列%20RabbitMQ%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-mq/《芋道 Spring Boot 消息队列 RocketMQ 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-mq/《芋道%20Spring%20Boot%20消息队列%20RocketMQ%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-mybatis/《芋道 Spring Boot MyBatis 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-mybatis/《芋道%20Spring%20Boot%20MyBatis%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-mybatis/《芋道 Spring Boot 多数据源（读写分离）入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-mybatis/《芋道%20Spring%20Boot%20多数据源（读写分离）入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-mybatis/《芋道 Spring Boot 数据库连接池入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-mybatis/《芋道%20Spring%20Boot%20数据库连接池入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-redis/《芋道 Spring Boot Cache 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-redis/《芋道%20Spring%20Boot%20Cache%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-redis/《芋道 Spring Boot Redis 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-redis/《芋道%20Spring%20Boot%20Redis%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-security/《芋道 Spring Boot 安全框架 Spring Security 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-security/《芋道%20Spring%20Boot%20安全框架%20Spring%20Security%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-test/《芋道 Spring Boot 单元测试 Test 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-test/《芋道%20Spring%20Boot%20单元测试%20Test%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-web/《芋道 Spring Boot API 接口文档 Swagger 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-web/《芋道%20Spring%20Boot%20API%20接口文档%20Swagger%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-web/《芋道 Spring Boot SpringMVC 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-web/《芋道%20Spring%20Boot%20SpringMVC%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-websocket/《芋道 Spring Boot WebSocket 入门》.md](vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-websocket/《芋道%20Spring%20Boot%20WebSocket%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-module-infra/src/main/java/cn/iocoder/yudao/module/infra/convert/《芋道 Spring Boot 对象转换 MapStruct 入门》.md](vendor/ruoyi-vue-pro/yudao-module-infra/src/main/java/cn/iocoder/yudao/module/infra/convert/《芋道%20Spring%20Boot%20对象转换%20MapStruct%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-module-infra/src/main/java/cn/iocoder/yudao/module/infra/framework/monitor/《芋道 Spring Boot 监控工具 Admin 入门》.md](vendor/ruoyi-vue-pro/yudao-module-infra/src/main/java/cn/iocoder/yudao/module/infra/framework/monitor/《芋道%20Spring%20Boot%20监控工具%20Admin%20入门》.md)
- [vendor/ruoyi-vue-pro/yudao-module-system/src/main/java/cn/iocoder/yudao/module/system/convert/《芋道 Spring Boot 对象转换 MapStruct 入门》.md](vendor/ruoyi-vue-pro/yudao-module-system/src/main/java/cn/iocoder/yudao/module/system/convert/《芋道%20Spring%20Boot%20对象转换%20MapStruct%20入门》.md)
- [vendor/yudao-ui-admin-uniapp/README.md](vendor/yudao-ui-admin-uniapp/README.md)
- [vendor/yudao-ui-admin-vue3/README.md](vendor/yudao-ui-admin-vue3/README.md)
- [vendor/yudao-ui-admin-vue3/src/components/icon/README.md](vendor/yudao-ui-admin-vue3/src/components/icon/README.md)
