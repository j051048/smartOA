# 数据库与缓存

## 先确定数据库用途

| 运行环境 | 初始化与升级方式 | 注意事项 |
| --- | --- | --- |
| Windows 本地开发 | [campus.cmd](../campus.cmd) 启动[独立 MySQL](MYSQL-WINDOWS.md)，Java 的 [local 配置](../apps/api/src/main/resources/application-local.yml) 自动运行建表脚本 | 使用 `.local/mysql-instance/data`。空库初次启动生成演示组织和随机密码，重启复用已有数据 |
| 正式学校 | 按[迁移与授权](../contracts/schema-migrations.md)管理独立 MySQL 8.4 专库。新校先看[安装说明](../contracts/school-install.md)，已有学校先做[备份和恢复演练](../contracts/school-operations.md) | 每校独立校码、账号、网络和恢复点。学校服务不自动建表，禁止导入本机试点库 |
| 公司运营中心 | 见[独立部署说明](../contracts/company-deployment.md)。公司后台与网关在同一主机共用一份本地 SQLite V7 台账，各运行一个实例 | 不复用学校 MySQL 账户、密钥、备份或数据目录 |

当前学校数据库基线 **050**，包含 149 张业务表、8 个视图、1394 个业务列。正式库另有 `campus_schema_history`。核对 [001 至 050 的 SQL 原件](mysql/init)和[版本校验清单](../version-baseline.json)，升级时按已登记版本继续，不单独挑选最后一个 SQL 文件。

| 版本范围 | 涉及模块 |
| --- | --- |
| 001–011 | 组织与报账、通知、票据和合同审核、风险规则、联合审核、预算与日程 |
| 012–021 | 报修、请假、通知、会议、场馆、微信、云草稿、审批与上传预审 |
| 022–034 | 材料制度、风险跟进、外协维修、食安与陪餐、积分、采购、学校模块和临时数据维护 |
| 035–041 | 模型与评测、灵活审批、付款、必经岗位和电子档案快照 |
| 042–047 | 考勤、会议督办、物资库存、差旅借款、学校积分和[商业授权](mysql/init/047_commercial.sql) |
| 048 | [归档付款设置与自动分派记录](mysql/init/048_payment_policy.sql)，升级后默认保留付款二次审批 |
| 049 | [陪餐岗位、轮值批次和开餐需求](mysql/init/049_meal_roster.sql)，历史记录保留原状 |
| 050 | [常用服务偏好、查询索引与食安岗位视图](mysql/init/050_desk_performance.sql)，升级后为新表补齐授权 |

`.local` 可能保存数据库、账号配置和私有运行数据。不要整体清理、复制给其他学校或提交到 Git。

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

[开发用 Compose](compose.yaml) 把 `mysql/init` 只读挂载至 `/docker-entrypoint-initdb.d`。首次初始化空卷时，MySQL 按文件名顺序执行目录内的 SQL（当前 001–050）。已有卷不会因容器重建而自动执行新增脚本或改写账号密码。正式学校升级由[迁移工具](../contracts/schema-migrations.md)校验历史与待执行版本。RC4.1 升至 RC4.2 仍为 050，保留原卷和迁移记录。

- 第一个脚本的 9 张表涵盖学校、组织、用户、角色范围、规则版本、报账修订、四审记录、附件和风险任务。时间按 UTC，金额按整数分。SQL 文件本身没有预置用户或真实业务数据。
- 退回重提产生新修订。学校标准四级依次为部门负责人、财务、分管领导、校领导。[审批配置](../contracts/approval-center.md)支持会签、加签、代理与交接。核对历史单据时需结合当次审批节点、签署记录和必经岗位，不能仅统计四条同意记录。
- 附件保留存储键及原件摘要。风险任务绑定同一学校、同一报账修订的附件和规则版本。相同附件、类型、规则和引擎版本重复派发时复用同一任务。合同与签收单分别处理，初始状态均需人工复核。任务状态应写入 MySQL，避免依赖临时缓存恢复。
