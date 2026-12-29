# 数据库与缓存

当前 Windows 试点由 [campus.cmd](../campus.cmd) 启动[独立 MySQL](MYSQL-WINDOWS.md)。数据目录为 `.local/mysql-instance/data`，Java 自动执行 [001](mysql/init/001_campus_core.sql)、[002](mysql/init/002_office.sql)、[003](mysql/init/003_notifications.sql)、[004](mysql/init/004_finance_review.sql)、[005](mysql/init/005_contract_review.sql)、[006](mysql/init/006_risk_policy.sql)、[007](mysql/init/007_risk_feedback.sql)、[008](mysql/init/008_voucher_edit.sql)、[009](mysql/init/009_joint_review.sql)、[010](mysql/init/010_budget.sql)、[011](mysql/init/011_schedule.sql)、[012](mysql/init/012_repair_providers.sql)、[013](mysql/init/013_repairs.sql)、[014](mysql/init/014_leave.sql)、[015](mysql/init/015_announcements.sql)、[016](mysql/init/016_meetings.sql)、[017](mysql/init/017_venues.sql)、[018](mysql/init/018_wechat.sql)、[019](mysql/init/019_claim_drafts.sql)、[020](mysql/init/020_approval_center.sql)、[021](mysql/init/021_material_preview.sql)、[022](mysql/init/022_formal_material.sql)、[023](mysql/init/023_risk_basis.sql)、[024](mysql/init/024_resubmission.sql)、[025](mysql/init/025_finance_clearance.sql)、[026](mysql/init/026_repair_official.sql)、[027](mysql/init/027_repair_reminders.sql)、[028](mysql/init/028_food.sql)、[029](mysql/init/029_meals.sql)、[030](mysql/init/030_agents.sql)、[031](mysql/init/031_purchases.sql)、[032](mysql/init/032_school_modules.sql)、[033](mysql/init/033_finance_handover.sql) 和 [034](mysql/init/034_maintenance.sql)，合计 94 张表和 7 个视图。032 至 034 分别记录学校模块版本、二审后风险责任移交和临时数据清理结果。034 同时扩展预约终态和系统事件。028 至 031 依次覆盖食堂安全、陪餐与督办、智能体积分、事前采购与批次核销。026 保存外协服务号授权、身份和模板消息队列，027 按工单环节记录手动与超时催办。022 至 025 依次保存正式制度发布依据、各风控版本的金额口径、退回补正说明、财务逐份核对和迟到结果跟踪记录，不会自动启用演示制度。021 保存上传预审结果、经办人核对记录和各报账版本采用的预审记录。020 添加部门审批配置、限时代理、在途报价分派与操作记录。原待审或挂起待审报价按原部门在岗负责人回填一次，其他业务保留原分派。006 增加风控版本与单据绑定，007 保存纠错反馈和对应原始提示，008 按报账修订和附件保留票据修正值、前后差异与原件摘要，009 保存联合审核原始字段及人工核对快照。010 新增年度计划、部门额度、项目额度与经费流水四张表，不自动分配额度或补扣历史单据。011 保存个人日程、状态与版本，数据按本人隔离。012 增加独立的校内维修员、外协维保角色和人员名册，013 保存维修工单、版本事件、关联照片和报账来源。014 保存请假申请和每次审批、销假的历史记录。批准的假期从原单计算进个人日历，不写入可编辑的日程表。015 保存行政通知、收件人快照、阅读回执与催办记录。016 保存会议、参会名单、首次签到时间与短时签到码摘要。会议业务时间均为北京时间，创建时间为 UTC。017 保存场馆每周开放时段、预约和操作记录，获批预约同时作为会议与普通申请的占用依据。018 新增微信绑定、分类订阅、授权请求去重和业务消息四张表。解绑删除身份和授权记录，业务消息仅保留校内收件人和固定提示。019 保存跨端报账草稿、按顺序引用的凭证和保存请求去重记录。删除或提交后清除可编辑内容、解除附件引用，保留结果以防重复操作。启动时只在没有风控配置时初始化 V1，保留已发布的规则和旧报账。空库首次启动生成演示组织和随机密码，重启复用已有数据。保留该目录与本地配置文件，切勿将 `.local` 当作可整体清理的缓存。

## 可选的 Docker 环境

下文适用于另行搭建的容器环境，独立于默认 Windows 试点。两种 MySQL 使用同一默认端口，请勿同时启动。默认试点通过数据库记录会话，不依赖 Redis。

此配置只供本机开发。MySQL 8.4 存放业务记录，Redis 7.4 只存临时缓存。仅绑定 IPv4 回环地址，启动不会自动改变主应用的数据源。

| 服务 | 宿主机默认地址 | 库与账号 | 密码变量 |
| --- | --- | --- | --- |
| MySQL | `127.0.0.1:13306` | `campus_office` / `campus_app` | `MYSQL_PASSWORD` |
| Redis | `127.0.0.1:16379` | 库 0 / `default` | `REDIS_PASSWORD` |

## 按需启动

在项目根目录用 PowerShell 创建本地配置。已有文件不会被覆盖。

```powershell
if (-not (Test-Path -LiteralPath infra/.env)) {
    Copy-Item -LiteralPath infra/.env.example -Destination infra/.env
}
```

在 `infra/.env` 中填写三个不同的本地随机口令，包括仅供数据库初始化的 `MYSQL_ROOT_PASSWORD`。不要复用生产口令或将本地配置提交到仓库。宿主机端口可通过 `MYSQL_PORT` 和 `REDIS_PORT` 修改。若当前终端已经设置同名环境变量，Compose 会优先采用终端值，请先核对来源。

```powershell
docker compose --env-file infra/.env -f infra/compose.yaml config --quiet
docker compose --env-file infra/.env -f infra/compose.yaml up -d --wait
docker compose --env-file infra/.env -f infra/compose.yaml ps
```

停止时执行 `docker compose --env-file infra/.env -f infra/compose.yaml down`。MySQL 数据卷保留，Redis 数据丢弃。容器间访问使用 `mysql:3306` 和 `redis:6379`。应用只使用普通账号，勿把数据库凭据放进 Web 或小程序。

## 初始化与约束

首次启动空 MySQL 卷时，镜像会按名称依次读取上述两个建表脚本。已有卷不会自动应用新脚本或改写账号密码。后续变更需走独立迁移。

- 第一个脚本的 9 张表涵盖学校、组织、用户、角色范围、规则版本、报账修订、四审记录、附件和风险任务。时间按 UTC，金额按整数分。SQL 文件本身没有预置用户或真实业务数据。
- 每次重新提交产生新修订，审批阶段 1 至 4 对应部门负责人、财务、分管领导、校领导。每个修订在每个阶段最多有一条决策。校园服务在事务中检查节点、审批人和状态，终审核对四次同意记录后写入唯一归档号。
- 附件保留存储键及原件摘要。风险任务绑定同一学校、同一报账修订的附件和规则版本。相同附件、类型、规则和引擎版本重复派发时复用同一任务。合同与签收单分别处理，初始状态均需人工复核。任务状态应写入 MySQL，避免依赖临时缓存恢复。
