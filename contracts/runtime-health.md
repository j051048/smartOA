# 运行监测与告警

学校超级管理员在 Web 的后台维护页查看运行监测。页面列出最近一次检查时间、数据库、风控服务和 OCR 环境。展开后台任务可查看上传预审、票据核验、合同风控、材料联审的排队和处理情况。

## 检查范围

- `GET /api/v1/status` 用于已有的公开服务检查。容器监控还应检查进程、数据库、磁盘和备份任务。应用进程完全停机时，自身的定时告警也会停止。
- `GET /api/v1/admin/runtime-health` 需要有效的 `super_admin` 登录态。未登录返回 401，无权限返回 403。接口只读，返回 `checkedAt`、`status`、`database`、`risk`、`ocr`、`alerts` 和 `queues`。存在告警时返回 HTTP 200 和 `degraded`，全部通过为 `ok`。数据库中断也可能使登录校验失败，此时从本机服务日志排查。
- 服务启动约 12 秒后开始检查，每轮结束 60 秒后继续。页面刷新可触发检查，15 秒内共用一次结果。后台维护页可见时每分钟更新一次，切回页面时立即刷新。统计只读取本校队列计数，不获取附件和正文。
- 风控探针调用内部服务的 `GET /health`，要求响应为 `ok` 且模式为 `manual_review`。超时 2 秒。不可用时保留人工核对。
- OCR 探针在本机启动独立 Python 子进程，检查工作文件、依赖、离线模型和清单摘要，超时 6 秒。检查期间不初始化推理模型。首次部署或升级时仍须走一笔合成单据验证实际推理、页码和定位。

## 服务端配置

| 变量 | 缺省值 | 作用 |
| --- | --- | --- |
| `CAMPUS_RISK_HOST` | `127.0.0.1` | 回环地址或单段内部服务名，如 `smartoa-risk`。仅在受控内网解析，禁用重定向。 |
| `CAMPUS_RISK_PORT` | `8010` | 内部风控 HTTP 端口，范围 1 至 65535。 |
| `CAMPUS_OCR_PYTHON` | 按操作系统选择 | Windows 使用 `.local/ocr-venv/Scripts/python.exe`，Linux 使用 `.local/ocr-venv/bin/python3`。覆盖值必须是 Python 可执行文件的绝对路径。 |
| `CAMPUS_OCR_RUNTIME` | `.local/ocr-runtime` | 允许使用绝对路径指定本机模型根目录，其下包含 `official_models`。 |
| `CAMPUS_OCR_MAX_CONCURRENCY` | `5` | 每个 API 实例最多同时处理 1 至 5 个后台识别任务。资源较少时可先用 1 至 2，结合峰值内存和排队时间调整。 |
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
