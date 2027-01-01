# 运行监测与告警

学校超级管理员在 Web「运行与交付」查看运行监测。页面列出最近一次检查时间、数据库、风控服务和 OCR 环境。展开后台任务可查看上传预审、票据核验、合同风控、材料联审的排队和处理情况。公司 AI 网关的授权、真实推理、扣费和退款须独立核验，不能从这四类本地任务的健康状态推断。

## 检查范围

- `GET /api/v1/status` 用于已有的公开服务检查。容器监控还应检查进程、数据库、磁盘和备份任务。应用进程完全停机时，自身的定时告警也会停止。
- `GET /api/v1/admin/runtime-health` 需要有效的 `super_admin` 登录态。未登录返回 401，无权限返回 403。接口只读，返回 `checkedAt`、`status`、`database`、`risk`、`ocr`、`alerts`、`queues` 和可选的 `performance`、`forms`、`experience`。依赖或队列告警时返回 HTTP 200 和 `degraded`，全部通过为 `ok`。数据库中断也可能使登录校验失败，此时从本机服务日志排查。
- 服务启动约 12 秒后开始检查，每轮结束 60 秒后继续。页面刷新可触发检查，15 秒内共用一次依赖和队列检查结果。后台维护页可见时每分钟更新一次，切回页面时立即刷新。
- 风控探针调用内部服务的 `GET /health`，要求响应为 `ok` 且模式为 `manual_review`。超时 2 秒。不可用时保留人工核对。
- OCR 探针在本机启动独立 Python 子进程，检查工作文件、依赖、离线模型和清单摘要，超时 6 秒。检查期间不初始化推理模型。首次部署或升级时仍须走一笔合成单据验证实际推理、页码和定位。

## 性能、报账体验与诊断

运行监测显示本实例最近 5 个自然分钟（含当前分钟）的 API 请求数、平均响应毫秒和 HTTP 5xx 比例，排除公开状态和运行监测接口。CPU 与内存为 JVM 可见环境的最近采样，容器内可能只代表容器配额。无请求时不计算平均值和比例，无法采样的资源显示「未检测」。这些观察值不改变依赖和队列的告警判断。

展开「报账体验统计」核对本校数据。最近 500 个报账版本中，已归档版本统计提交到归档平均用时，已通过或退回版本统计退回比例，重提另计。最近 500 份成功预审中，发票和签收单按是否保存了字段修正统计修正比例。读取失败时显示不可用。无样本的指标不计为零。

「提交校验失败率」取本实例最近 60 个自然分钟内直接提交和草稿提交返回 HTTP 400 的次数，除以 400 与 2xx 次数之和。页面校验拦截、断网未送达、权限拒绝、版本冲突及服务错误均不计。请求与提交计数重启清空，报账和预审统计从校内数据库读取。

点击「导出脱敏诊断」可在浏览器下载 JSON。仅含检查时间、依赖状态、固定告警码、队列计数和时长、性能汇总及排查建议，不含报账体验、人员、单据、原文、路径或凭据。文件留在本机，由校方核对后决定是否提供给售后。

## 服务端配置

| 变量 | 缺省值 | 作用 |
| --- | --- | --- |
| `CAMPUS_RISK_HOST` | `127.0.0.1` | 回环地址或单段内部服务名，如 `smartoa-risk`。仅在受控内网解析，禁用重定向。 |
| `CAMPUS_RISK_PORT` | `8010` | 内部风控 HTTP 端口，范围 1 至 65535。 |
| `CAMPUS_OCR_PYTHON` | 按操作系统选择 | Windows 使用 `.local/ocr-venv/Scripts/python.exe`，Linux 使用 `.local/ocr-venv/bin/python3`。覆盖值必须是 Python 可执行文件的绝对路径。 |
| `CAMPUS_OCR_RUNTIME` | `.local/ocr-runtime` | 允许使用绝对路径指定本机模型根目录，其下包含 `official_models`。 |
| `CAMPUS_OCR_MAX_CONCURRENCY` | 独立 Java 进程默认 `5`，学校容器 `2`，演示容器 `1` | 每个 API 实例最多同时处理 1 至 5 个后台识别任务。资源较少时可先用 1 至 2，结合峰值内存和排队时间调整。 |
| `CAMPUS_OCR_REUSE_MODEL` | 默认 `true`，可设 `false` | 合并财务与联合审核使用的本机 Paddle 模型最多保留 1 个空闲进程，空闲 30 秒或处理满 6 份即退出。保留原并发上限，繁忙时不排队等同一个模型。内存紧张时可关闭，重启 API 后生效。 |
| `CAMPUS_ALERT_QUEUE_AGE_SECONDS` | `600` | 正整数。排队或执行中的任务自上次状态更新起达到此秒数即告警。 |
| `CAMPUS_ALERT_FAILURES` | `3` | 正整数。每类队列最近一小时更新且当前仍为失败的任务数达到阈值即告警。 |

五个消费者在领取任务前轮候并发名额，两个上传预审消费者合并统计。等待期间任务保持排队状态，定时线程可执行其他任务。PDF 页面预览沿用单独的并发限制。多实例部署需按各实例并发数之和估算总负载。

工作目录应包含 `services/risk`、`services/paddle_ocr`、模型清单和 `services/risk/requirements-ocr-win.lock`。该锁文件参与已有识别缓存的版本计算，Linux 镜像也须保留。模型根目录下的 `official_models/PP-OCRv6_small_det` 和 `official_models/PP-OCRv6_small_rec` 必须与 `services/paddle_ocr/model_manifest.json` 匹配。本机试点的 `pilot-package.mjs` 在打包和复验时均校验这些文件。旧包缺少工作文件时，请从对应源码重新构建并复验。

## 告警处理

首次发现异常时应用输出 `event=runtime_alert code=...`，持续异常每 15 分钟提醒一次。恢复时输出 `event=runtime_recovered code=...`。可由校内日志平台按事件名接入值班提醒。默认不向外部发送消息。日志只记录固定分类、错误码和进程状态，避免记录路径、凭据、业务原文及 Python 标准错误。

| 告警码 | 核查步骤 |
| --- | --- |
| `database` | 核对数据库连接、迁移版本和运行账号对四张队列表的查询权限。数据库异常期间队列计数为空。 |
| `risk` | 在 API 所在网络内复核服务名、端口和健康响应。 |
| `ocr` | 使用 API 运行账户和同一工作目录执行配置的 Python 加 `-B -m services.risk.runtime_probe`。成功只输出 `ok`。失败时核对解释器、依赖版本、模型挂载和工作文件。 |
| `*_slow` | 看最长停留秒数、排队和运行数量，核对 CPU、内存、储存及消费者日志。 |
| `*_failures` | 查找 `event=document_worker_failure`，区分启动、超时、进程退出、管道和输出上限，再从有权限的业务页面核对失败材料。 |

队列前缀依次为 `preview`、`finance`、`contract`、`joint`。单项统计包括 `queued`、`running`、`failed` 和 `oldestSeconds`。更新时间按数据库 UTC 时钟计算。任务重试成功后会从当前失败数中移除。告警不会自动重提单据、改变审批结论或删除数据。

## 独立巡检与值班通知

[school-watch.mjs](../scripts/school-watch.mjs) 是可单独运行的 Node 22 脚本。由学校的计划任务或定时器每分钟执行一次，每个探针禁止重叠运行。建议从另一台机器独立探测正式 HTTPS 入口，应用机另做队列、磁盘和备份检查。独立检查调度器的存活和最近一次输出，避免整机停机时本机告警一起中断。监测任务只需要下表中指定的配置，无需管理员令牌、数据库登录或备份密钥。

| 环境变量 | 用法 |
| --- | --- |
| `CAMPUS_SCHOOL_CODE` | 学校代码，用于选择本地状态与副本目录，不随通知外发 |
| `CAMPUS_WATCH_URL` | 学校入口的 HTTPS 源地址，无路径、用户信息或查询串。请求固定的 `/api/v1/status`，校验服务标识和学校模式。仅回环地址允许 HTTP |
| `CAMPUS_WATCH_STATE` | 每个探针独立的可写持久化绝对目录。预先创建并限制权限，Linux 需本人所有且 0700 |
| `CAMPUS_HEALTH_DIRECTORY` | 可选。对 API 进程和监测进程分别指定映射到同一专用目录的绝对路径。API 应有写权限，监测器只读。未设置时不启用队列心跳文件 |
| `CAMPUS_BACKUP_ROOT`、`CAMPUS_REPLICA_ROOT` | 可选。只读的定时备份与[加密副本](school-operations.md)根目录。验证记录、文件大小和 27 小时时效，内容认证由备份及转存任务执行 |
| `CAMPUS_WATCH_DISK`、`CAMPUS_WATCH_MIN_MIB` | 可选。检查指定绝对路径所在卷的可用空间，默认下限 2,048 MiB |
| `CAMPUS_WATCH_CERT_DAYS` | 可选。默认提前 14 天提醒。使用内部 CA 时由运维为监测进程提供可信 CA，例如 Node 的 `NODE_EXTRA_CA_CERTS` |
| `CAMPUS_WATCH_HOOK`、`CAMPUS_WATCH_TOKEN` | 默认仅本机输出。经授权后可为每校指定独立的 HTTPS JSON 接收器与可选 Bearer 令牌，明文 HTTP 仅限本机回环中继。禁止跟随重定向。密钥仅注入监测进程 |

在仓库根目录执行。下列第一条仅做合成测试，第二条使用运维提供的配置执行一次。

```sh
node --test scripts/school-watch.test.mjs scripts/school-backup.test.mjs
node scripts/school-watch.mjs
```

API 启用心跳后会将 UTC 毫秒时间戳、固定告警码和性能汇总 `performance` 原子写入 `runtime-health.json`。该文件不含 `forms` 和 `experience`，性能汇总默认不上报公司。目录必须预先创建并具有写权限，禁止与 Web 静态目录共用。容器使用独立挂载目录，运行 API 的 UID 10001 可写，同用户的本机探针可读。探针超过三分钟未收到有效心跳就报告 `heartbeat_stale`，在缺少可靠数据时保留已经发现的队列异常。恢复后以最新一轮为准。未启用该文件时原有后台监测与日志照常工作。

其他告警包括 `service_down`、`certificate_invalid`、`certificate_expiring`、`disk_low`、`disk_unavailable`、`backup_failed`、`backup_stale`、`backup_retention`、`backup_unavailable`、`replica_unavailable`、`state_invalid` 和 `notification_failed`。入口和通知请求均限时五秒，响应上限为 16 KiB。先在隔离环境演练停机、磁盘不足、跨校备份、告警接收失败和恢复。

首次发现、状态变化及故障持续每 15 分钟发送一次。外发字段只有 `event=school_health`、UTC 毫秒 `at`、当前异常 `alerts` 和恢复项 `recovered`。不附带请求地址、业务数据、身份或日志。接收端应返回 2xx 并按学校渠道与状态幂等处理。响应只代表接收器已应答，正式值班仍需人工确认到达。失败保留待报告项并在下一轮重试。退出码 0 表示健康，2 表示存在告警，1 表示监测执行或发送失败。监测器故障由独立调度器报警。
