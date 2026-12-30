# 校园智慧办公容器交付

基础镜像按 Linux x86-64 设计，使用 Docker BuildKit 和 Compose v2。Windows 可继续运行[单机学校服务](school-deployment.md)和 PowerShell 验收，也可用 Linux 容器。每所学校单独使用项目名、数据库、网络、卷和密钥。MySQL 8.4 由校方或部署平台单独托管。

## 先选环境

| 场景 | 启动入口 | 数据和约束 |
| --- | --- | --- |
| 本机开发 | 现有脚本，默认 local，环境标识 development | 默认只监听回环地址，使用本机 13306 的 campus_office |
| 独立演示 | `deploy/compose.demo.yml`，CAMPUS_ENV=demo | 仅用独立的 campus_office 和 campus_app，允许演示建表与样例账号。Web、小程序提示演示环境，只用合成数据 |
| 单校正式 | `deploy/compose.school.yml`，CAMPUS_ENV=school | 仅用 campus_校码，数据库必须与校码一致。启动时检查 SQL 摘要、迁移状态与学校身份，不导入样例数据 |

API 镜像要求显式指定 demo 或 school，自动选择相应 Spring profile。旧演示服务器在部署新镜像前要先准备 `CAMPUS_ENV=demo`、`CAMPUS_DEMO_DB_HOST`、`CAMPUS_DEMO_DB_PORT` 和 `CAMPUS_MYSQL_PASSWORD`，删除原来的 `SPRING_DATASOURCE_*` 等覆盖配置，确认 MySQL 能用 TLS。若用 Compose 还要提供 `CAMPUS_DEMO_NETWORK`。不要将演示库改名作为学校库。演示持久卷含本机体验账号和缓存，限制访问，新版本模型变更时核对摘要。

Coolify 可维持 Web、API、MySQL 独立资源。两个应用以仓库根目录构建 `deploy/Dockerfile.web` 和 `deploy/Dockerfile.api`，API 在专用内网注册 `smartoa-api` 别名。仅发布 Web，通过反向代理终止 HTTPS，限制请求来源，避免向公网发布 8080、8010、3306。Compose 示例仅映射宿主机 127.0.0.1 的 Web 端口。使用容器代理时让代理加入相应前端网络。不要跨学校共用带相同 API 别名的网络。

## 先做交付检查

从仓库根目录运行。配置检查使用临时合成参数，不读取项目 .env 或校园密钥，不连接数据库。

```sh
python3 -B scripts/container-check.py
```

已有独立 Compose 可执行文件时可追加 `--compose /绝对路径/docker-compose`。有本机 Linux Docker 引擎和 OpenSSL 后，使用以下命令构建并演练。请预留镜像、依赖和模型下载空间，避免在正式宿主机试跑。

```sh
python3 -B scripts/container-check.py --live
```

脚本只用本机默认 Docker 上下文，为此次运行生成项目名、内网、临时 MySQL 8.4 和随机口令。生成临时签发机构及私钥，核对受信连接、错误主机名和错误 CA 拒绝，再执行新校授权复查、迁移、建校、首次强制改密、Web 代理登录、运行检查、合成数字 OCR、自动备份状态、手动备份验真和无网络新卷恢复。加上 `--journey` 后，用 CI 相同的 Chromium、Playwright、中文字体和 openpyxl 运行开校导入、退补四审与打印。退出时仅清理本轮项目、数据库、临时卷及镜像标签，不清理共享构建缓存。真机、正式域名、外部消息与校方数据仍需独立验收。

容器 Web 仅在入口传入 `X-Forwarded-Proto: https` 时发送 HSTS。只允许受信任的 HTTPS 入口访问 Web，入口应覆盖客户端传来的协议头。验收首页、静态文件、API 和错误响应的 CSP、禁止嵌套、缓存和来源策略。学校如启用动态验证码，按[账号安全](account-security.md)向 API 单独提供动态码密钥。备份和恢复不携带该密钥，接管启动时单独提供。

## 首次交付

1. DBA 创建空库 `campus_<校码>`，字符集 utf8mb4，排序规则 utf8mb4_0900_ai_ci。为学校准备独立的数据库网络、可在容器中解析的主机名。确认目标为空和来源网段正确。数据库账号授权工具仅适用于新校，已有学校参考下一节。
2. 参考 [配置模板](../deploy/school.env.example)，复制到仓库外仅运维账号可读的位置，填好唯一发布标签与运行时配置。示例将建校阶段的受限文件记为 `/secure/opening.env`。涉及口令的值用单引号包裹以避免 Compose 插值。三组账号独立，使用不同的随机强密码。`CAMPUS_SCHOOL_DB_ACCOUNT_HOST` 对应数据库看到的客户端来源，须覆盖授权、迁移、API 与备份任务。备份密钥用每校独立随机 32 字节的标准 Base64，单独托管历史版本。
3. 跨主机正式连接配好 `CAMPUS_DB_CA_FILE`，指向仓库外公共 CA 文件，证书须覆盖数据库域名。命令中保留 `compose.ca.yml`，此时所有客户端强制 VERIFY_IDENTITY。API 启动时复制 JVM 信任库并临时加入该 CA。只有隔离合成测试可显式设置 `CAMPUS_ALLOW_TEST_DB_TLS=1` 并省略第二个 `-f`，此时 REQUIRED 只加密。正式配置应始终保留 CA 文件和主机名校验。涉及凭据时用 `config -q`，避免把渲染后的配置贴进日志。
4. 在受控终端执行以下步骤。示例变量 SCHOOL_PROJECT 表示同一所学校的固定 Compose 项目名。确认部署终端无同名环境变量覆盖文件配置。各任务只接收各自需要的凭据。

```sh
set -eu
export SCHOOL_PROJECT=school-example
config=/secure/opening.env
campus_compose() {
  docker compose -p "$SCHOOL_PROJECT" --env-file "$config" \
    -f deploy/compose.school.yml -f deploy/compose.ca.yml "$@"
}
campus_compose --profile '*' config -q
campus_compose --profile '*' build api web migrate backup
campus_compose run --rm --no-deps grants prepare
campus_compose run --rm --no-deps migrate plan
campus_compose run --rm --no-deps migrate apply
campus_compose run --rm --no-deps migrate check
campus_compose run --rm --no-deps grants activate
campus_compose run --rm --no-deps initialize --initialize-school
```

5. 完成一次性建校后，将 DBA、迁移、初始口令从常驻环境中移除，密钥另行保管。`/secure/runtime.env` 仅留运行参数、备份配置与必要的微信配置。供应商未开通时彻底省略微信参数。首次登录使用管理员账号完成学校制度、预算、部门和四级审批人核定。

```sh
config=/secure/runtime.env
campus_compose --profile ops up -d --no-build --wait --wait-timeout 300
campus_compose --profile ops ps
campus_compose exec -T backup node /app/scripts/school-backup.mjs health
```

## 旧校升级和回退

- 禁止给正式学校启用无审批的 main 分支自动部署。先校验镜像标签、版本与迁移文件，在副本上演练。未接管的单机学校仍可沿用原启动方式。正式容器要求完整历史。不要在旧库上执行 prepare、activate 或 initialize。
- 维护窗口停写，核实最后一份备份和恢复结果。停止自动备份后再迁移。专用迁移账户执行 plan，确认目标和变更后 apply、check。未登记的 032、033、034、035、036、037 需从历史发布记录确认原版本，显式提供 `--baseline=032` 等参数。新表同步补充业务账号表级权限。参见[迁移和中断处置](schema-migrations.md)。
- 启动与库版本匹配的构建并核对登录、待办、原件、预算、归档及监测。无结构变化可回到同一库版本的旧镜像。若表结构已变更，在隔离实例恢复对应备份、核对增量业务并经校方确认再切换。禁止回写原库、删除历史或用旧 API 强行启动。
- Web 和 API 在部署平台独立确认构建与健康状态，核对同一次发布的两个版本。公有仓库禁止放入配置、密钥、备份、真实附件和学校名册。合并上游前做好本地改动副本，核对历史、差异和部署触发器。本轮只在本地快进到 `e9b518a`，未推送。

## 自动备份与恢复演练

`ops` 配置启动调度。首次立即备份，默认北京时间每日 02 点、保留 7 天，失败后 15 分钟重试。新副本必须通过校验才能清理已到期的自动副本。手动快照保留。安排独立异地副本和定期恢复演练，备份命名卷属于交付资产，禁止执行带 `--volumes` 的下线操作。

```sh
campus_compose run --rm --no-deps backup backup
campus_compose run --rm --no-deps backup verify "${BACKUP_ID:?}"
docker compose -p "$SCHOOL_PROJECT" --env-file /secure/restore.env \
  -f deploy/compose.restore.yml run --rm --no-deps restore restore "$BACKUP_ID"
```

`BACKUP_ID` 取自成功日志，保留原文件名，命令中不带扩展名。恢复配置只需相同发布标签、校码、匹配的备份密钥及每次新生成的 `CAMPUS_RESTORE_ID`。演练时不注入原库凭据。恢复容器禁网，源卷只读，仅允许全新恢复卷。通过后新卷含明文数据库，需保护或按授权销毁。若要正式接管新实例，必须在演练前另配恢复管理员口令，验收与切换须分开。详见[恢复与 Windows 计划任务](school-operations.md)。

## 健康检查与外部依赖

- Web `/healthz` 检查 Nginx。API `/api/v1/status` 经过数据库读取，容器同时检查内部风控 `/health`。风控进程意外退出时停止同容器的 API 并非零退出。容器 unhealthy 需要外部监控处理，单靠重启策略无法处理所有异常。
- 超级管理员在 Web「组织管理 → 后台维护」查看三项依赖和四类队列。运维平台采集 `runtime_alert`、`runtime_recovered`、`school_backup_failed` 和备份健康状态。外部通知需单独设定接收人并实测。参见[运行监测](runtime-health.md)。
- Windows 复用现有离线虚拟环境。Linux 使用系统 Python 3.11 和哈希锁定的 x86-64 依赖。默认内置 FastAPI 和本地 OCR，可按需设置内网风控别名。`CAMPUS_AI_ENABLED` 默认关闭。启用模型时仅向 API 进程提供接入设置，迁移、备份、初始化、恢复和演示服务无需密钥。详见[统一大模型接口](ai-gateway.md)。
