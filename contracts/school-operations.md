# 单校 HTTPS 与备份恢复

Linux 校内安装与隔离恢复入口见[Linux 交付](linux-delivery.md)。Windows 配合[独立学校部署](school-deployment.md)使用。以下操作均以仓库根目录为工作目录。Linux 容器与 Windows 共用 `CAMPUS01` 加密备份格式，保留原始文件名、校码和密钥即可离线验真。实际恢复还要复核全库 SQL 摘要，跨系统、客户端版本或数据库配置变更须先演练。

学校数据库备份不含公司台账、网关供应商密钥或运行环境文件。另行保护校方运行配置及签发公钥。恢复副本试办时保持外发关闭，避免两端同时派发微信通知或请求付费模型。正式接管前确认仅一处可写，核对公司与校方在途调用、授权月份和积分差异，再按批准顺序恢复外部服务。

**另存可恢复的应用版本。** 在备份记录中关联本校签名包、镜像 ID、工具版本和经核实的配置副本。Coolify 手工部署保留原 API 与 Web 成品及挂载记录。Docker 缓存随时可能失效，不能用于承诺恢复时间。隔离恢复时先复核对应版本的模型文件和合成中文 PDF，再抽查归档原件与历史预览。不要用新生成的底图覆盖已封存证据。

## Linux 自动备份和隔离恢复

定时备份执行前会使用原只读账号和既定 TLS 策略检查数据库是否就绪。对启动时的 MySQL 2003、2005、2013 临时连接错误按 1、2、4、8 秒等待再试。认证、证书、权限和原件校验错误仍会触发失败告警。重启后检查最近一次 `school_backup_verified` 的时间和容器健康状态。

使用 `deploy/compose.school.yml` 的 `backup` 服务，每校、每卷只运行一个调度实例。镜像 `deploy/Dockerfile.backup` 内置 Node 22 和 MySQL 8.4 工具。容器以 mysql 用户运行。新命名卷继承镜像的目录权限，已有挂载需保证 `/backups`、校码子目录和 `/recovery` 属于该用户且权限为 0700。勿将学校原库数据卷挂到恢复容器。

| 仅提供给备份服务的配置 | 要求 |
| --- | --- |
| `CAMPUS_SCHOOL_CODE`、`CAMPUS_SCHOOL_DB_HOST`、`CAMPUS_SCHOOL_DB_PORT` | 学校校码、内网主机名和 MySQL 实际监听端口，通常为 3306 |
| `CAMPUS_SCHOOL_DB_CA`、`CAMPUS_SCHOOL_DB_TLS` | 跨机必须提供 CA 文件绝对路径，只读挂载并使用 VERIFY_IDENTITY 校验主机名。回环连接未提供 CA 时使用 REQUIRED。隔离测试专用的 `CAMPUS_ALLOW_TEST_DB_TLS=1` 禁止带到学校环境 |
| `CAMPUS_SCHOOL_BACKUP_USER`、`CAMPUS_SCHOOL_BACKUP_PASSWORD` | 限定来源，仅对本校库授予 SELECT、SHOW VIEW，核对库名中下划线已转义。使用独立账号 |
| `CAMPUS_SCHOOL_BACKUP_KEY` | 每校独立的随机 32 字节密钥，标准 Base64。密钥历史与加密异地副本分开保管 |
| `CAMPUS_BACKUP_HOUR`、`CAMPUS_BACKUP_RETENTION_DAYS` | 北京时间整点 0 至 23，默认 2。保留天数 0 至 3650，默认 7，0 停用自动清理 |

首次启动或错过日期时立即备份，每分钟检查一次。备份失败 15 分钟后重试。日志事件 `school_backup_verified` 给出编号、字节数与摘要，成品在 `/backups/<校码>/<编号>.campus`。可用同一服务的单次命令 `backup` 制作手动副本。成功后仅清理已到期、具备本校调度标记且重新验证通过的自动副本，保留手动副本和最新备份。旧密钥或损坏导致校验失败时保留该副本，报告清理异常。轮换密钥前先转存并验证旧批次，保管旧密钥与对应编号。勿在备份时并行执行数据库迁移。

监控容器退出、`unhealthy` 和错误日志 `school_backup_failed`，按 `phase` 定位。健康检查核对最近调度结果、时间和文件大小，失败、超过 27 小时、丢件或保留策略异常都会标记为不健康。仍需安排异地恢复演练以发现内容损坏。单次 MySQL 客户端进程时限 15 分钟，单轮导出或恢复辅助进程上限 1 小时。上线前以目标数据规模实测时长及磁盘空间，并验证告警渠道。

恢复用独立的 `deploy/compose.restore.yml` 或以下等效命令。选择只含 `CAMPUS_SCHOOL_CODE` 和对应 `CAMPUS_SCHOOL_BACKUP_KEY` 的仓库外受限文件。恢复演练默认生成一次性随机管理口令且不输出。仅在授权交接新实例时通过该文件另传独立的 `CAMPUS_SCHOOL_RESTORE_ADMIN_PASSWORD`，格式同备份密钥。下例中 `BACKUP_VOLUME` 为已有的备份卷名，`BACKUP_ID` 为不含扩展名的备份编号。

```sh
set -eu
docker build -f deploy/Dockerfile.backup -t smartoa-backup:local .
docker volume inspect "${BACKUP_VOLUME:?}" >/dev/null
docker run --rm --network none --env-file /etc/smartoa/recovery.env \
  -v "$BACKUP_VOLUME:/backups:ro" smartoa-backup:local verify "${BACKUP_ID:?}"
recovery_volume=$(docker volume create)
printf '本次恢复卷 %s\n' "$recovery_volume"
docker run --rm --network none --env-file /etc/smartoa/recovery.env \
  -v "$BACKUP_VOLUME:/backups:ro" -v "$recovery_volume:/recovery" \
  smartoa-backup:local restore "$BACKUP_ID"
```

独立恢复进程拒绝外部网络、源库配置或非空恢复卷。校验通过后，在 `/recovery/data` 初始化新实例，仅监听容器回环地址的 13396 端口。导入后检查附件、引用与全库摘要并停机。任何一次尝试后均需保管恢复卷，失败后使用另一个新空卷。校验迁移记录与应用版本，复查业务和权限后再另行安排切换。完整性检查兼容原版库和增加 `campus_schema_history` 的库，不替代迁移检查。

## Windows 运维环境

使用 Windows x64、PowerShell 7.2 以上、Node.js 22 以上和本机 MySQL 8.4。备份工具复用 `scripts/mysql.ps1` 校验过的离线 MySQL 客户端、服务端和端口归属检查。演练、备份、验证和恢复均在单独的 PowerShell 进程执行。

## 先做离线验收

准备已编译的 Web 目录、Maven 离线缓存、JDK、可通过 `python` 运行的 Python 和 openpyxl，以及 `.local/downloads/mysql-8.4.13.1-winx64.zip`。在专用测试机执行以下命令。

```powershell
.\scripts\school-check.ps1 -Build -Operations
```

可加 `-WebRoot` 指定独立的 Web 编译目录，默认 `apps/web/dist`。演练只用随机新库和合成样本，不需要学校账号。端口被占用时应先检查占用者，勿停止其他项目或已有服务。

1. 在 13386 和 18286 验证建校、模块开关和重启。用内存中短期签发的 `school.test` 证书启动 18486，测试客户端只在本次请求信任该证书，无需安装根证书、改 hosts 或关闭验证。
2. 验证错误域名、不受信证书、跨域、私有文件访问、过大请求及匿名访问会被拒绝。经 HTTPS 新建两个部门，下载真实 Excel 模板，在内存中填入六名合成人员，分预览和确认两步导入。每个账号分别登录，检查教师和超级管理员的操作边界。
3. 核对开通向导从未就绪到可试办的变化。保存四个不同的审批人，发布五类合成材料清单，由财务发布本年度部门及项目额度。演练里的金额、材料要求仅用于验证接口。
4. 教师通过草稿提交 128.50 元的采购报账。部门初审、财务退回后核对预算释放。保留原发票并替换签收单，再提交时检查沿用原单号且版次递增。依次验证部门、财务、分管领导和校领导审批。财务处置未完成时通过操作应受阻，完成手工核对后再放行。核对审批单打印数据、两版材料差异、归档号以及两次预占、一次释放、一次扣减。
5. 停止本次 API，用仅具备 SELECT 和 SHOW VIEW 的账号手动备份，再连续执行两次计划备份，确认同一时段只生成一份自动副本。关闭本次源库，移除密钥后检查计划备份状态，重新注入密钥后独立验证两份成品。将计划备份复制到同机另一受限目录并分别认证两份密文。故意换校码、换密钥和修改副本，验证均被拒绝。只从独立副本向端口 13396 的新空库恢复，核对表和视图、原件引用及全库导出摘要。这一步不包含跨主机切换。
6. 在恢复库新建受限应用账号，重启 `school` 服务。所有账号重新登录，复查开通状态、审批人、历史版本、签字、打印接口、财务处置、预算流水和越权拒绝。逐字节下载核对三份原件，并与源库的业务摘要比对。首次提交和补件重提都会重复请求验证幂等性。核对恢复后站内消息编号、状态与原记录一致，退回和归档各通知一次。此步骤只在隔离实验库执行，单独运行 `school-backup.ps1 -Action restore` 不会启动应用。
7. 检查源库默认禁止删除。仅在独立恢复演练实例上开启清理，并在完成上述比对后构造过期样本。等待预约定时任务实际执行，再重放同步和清理，核对会议关联、退回及归档凭证、草稿、人工修正记录与审计。详见[后台维护与预约自动更新](maintenance.md)。

验收结束自动停止本次进程，保留隔离演练目录。验收密钥只在本次进程内有效。上述演练覆盖 HTTPS 业务接口和静态资源加载，使用合成 PDF 与财务人工复核路径。正式 OCR 模型、真机微信、公网证书和学校数据需要另行验收。

### 可选的浏览器验收

准备好包含「新校开通」页面的同版 Web 产物、Microsoft Edge 和 Playwright。脚本优先复用现有测试运行时的 Playwright，也可使用本机项目依赖。在仓库根目录执行以下命令。

```powershell
.\scripts\school-check.ps1 -Build -Operations -OnboardingUI
```

此模式在同一次演练中启动无头 Edge。使用前面登录获得的短期会话，浏览器请求由测试程序经同一 HTTPS 网关转发。检查空校默认显示人员导入入口，从向导进入 Excel 预检、确认导入，再检查配置后的试办状态、四级审批模拟和指定部门的审批人。财务从归档台账打开审批单，检查归档号和四条审批记录，输出单页 A4 PDF。其他业务操作沿用接口测试。未安装浏览器依赖时可单独使用 `-Operations`，这时人员导入和打印数据通过接口校验。

验收记录保存在 `.local/verification/school/<本次编号>/pilot/.local/` 下，分别为 `school-empty.png`、`school-ready.png`、`school-route.png` 和 `first-approval.pdf`。审批单二维码指向隔离测试域名。分享验收记录时只选择这些合成样本，切勿打包整个目录，其中还包含测试数据库和连接凭据。

## 提供 Web 和 API 的同域 HTTPS

正式入口由授权运维在预发布验证后配置。先启动 `school` 模式的 API，再由独立低权限服务进程运行 `node scripts/school-https.mjs`，只向入口进程传入下列环境变量。

| 配置 | 说明 |
| --- | --- |
| `CAMPUS_HTTPS_HOST` | 证书覆盖的正式小写域名，不带协议或端口 |
| `CAMPUS_HTTPS_BIND`、`CAMPUS_HTTPS_PORT` | 默认仅绑定 127.0.0.1，端口 443。需要对外提供服务时指定获准网卡的 IPv4 地址，防火墙只开放该入口 |
| `CAMPUS_HTTPS_WEB` | 与 API 同版的 Web 编译目录绝对路径 |
| `CAMPUS_HTTPS_CERT_FILE`、`CAMPUS_HTTPS_KEY_FILE` | PEM 证书链和对应私钥的绝对路径，放在仓库及 Web 目录之外，限制读取权限 |
| `CAMPUS_PORT` | 同机 Java API 的回环端口，默认 8080 |

入口检查证书有效期、域名、Web 引用和学校 API 状态。仅提供编译资源及 `/api/v1/`，保留鉴权、附件下载和微信回调的查询参数。TLS 最低 1.2，启用一年 HSTS，禁止跨域和代理缓存。单次请求限 6 MiB，上传单件仍按 API 的 5 MiB 校验。上游空闲超时 125 秒，超时不会自动重放写入。入口读入 Web 和证书后保存在内存，更新需安排服务重启。上线前从外部验证完整证书链、状态、登录、附件上传下载、真实微信域名和回调，并配置到期告警、进程守护与访问限流。不得把数据库、风控服务或 Java 端口直接对外开放。

## 用学校独立的只读账号备份

向备份进程注入与学校服务一致的 `CAMPUS_SCHOOL_CODE`、`CAMPUS_SCHOOL_DB_PORT`。另设 `CAMPUS_SCHOOL_BACKUP_USER` 和 `CAMPUS_SCHOOL_BACKUP_PASSWORD`，只在 `campus_校码` 授予 SELECT、SHOW VIEW。授权时核对库名下划线已正确转义，使用与服务账号不同的用户。工具只连本机，预留测试端口 13306 至 13396 中以 6 结尾的端口。为每所学校在外部密钥库生成独立的 32 字节随机密钥，通过 `CAMPUS_SCHOOL_BACKUP_KEY` 注入标准 Base64 值。保管密钥历史和备份编号对应关系。不要在命令行、脚本、仓库或备份目录保存密钥。

```powershell
$snapshot = .\scripts\school-backup.ps1 -Action backup
$snapshot | Select-Object id,protectedBytes,elapsedSeconds,counts
```

- 默认保存在 `.local/school-backups`，也可统一指定 `-Directory` 为单独的本地绝对目录。新目录只给当前操作账号授权。已有目录须预先核对访问权限。备份按 UTC 和随机编号命名，文件名为 `<编号>.campus`，转存时保留原名。
- 覆盖本项目的表结构、数据、视图和库内上传原件。040 起，校验流程快照引用的必经岗位版本是否存在，以及主审岗位是否齐全。039 起，备份和恢复时核验六张付款表是否齐全，检查银行回单原件的 SHA-256，统计付款明细、回单及会计凭证数量。恢复切换前应核对快照之后的银行流水与冲正记录，经财务确认后恢复付款登记。先校验学校、InnoDB、原件长度、SHA-256 和报账附件引用，再通过单事务导出、gzip 压缩及 AES-256-GCM 加密，回读校验后才发布成品。校码和编号参与认证。导出期间避免迁移和结构变更，需精确对账时暂停写入后再备份。统计来自导出前的检查，在并发写入时可能与恢复时数量略有不同。
- 备份失败不使用残留的 `.partial`。按校方要求安排定时任务、失败告警、加密异地副本和定期恢复演练，另行保管部署包、配置、微信凭证、数据库授权、证书及密钥。本工具不含增量日志或按时间点恢复。

041 起，备份前和隔离恢复后执行[归档证据校验](../scripts/archive-integrity.sql)。同步保留该 SQL 与备份脚本。校验范围包括归档编号与单据版本、清单的原始 UTF-8 字节摘要、分件数量、顺序、字节长度及 SHA-256。备份与恢复输出中的 `evidenceRecords`、`evidenceParts` 分别表示清单数和分件数。旧档仍计入 `archives`，不计入已冻结清单。旧版备份可以隔离恢复，需按[迁移步骤](schema-migrations.md)升级后再启动新版应用。

遇到检验失败时，请保留故障库和独立存放的可信备份，排查缺件或摘要差异。切换前抽验已归档报账的重印、原件、复核结论及付款关联。摘要校验能发现内容与清单不一致，不能证明拥有数据库管理权限的人从未同时改动内容和清单。

## Windows 计划备份和健康检查

以下命令每次执行一轮即退出，不会注册计划任务。由授权运维在 Windows 任务计划程序中配置专用账号，每 15 分钟调用一次 `scheduled`，指定项目根目录为起始目录。仅从受控环境向进程提供上节的校码、备份账号、密钥和数据库配置，切勿将凭据填入任务参数。监控进程可单独执行 `health`，只需要校码和目录读取权限。

```powershell
pwsh.exe -NoProfile -NonInteractive -File .\scripts\school-backup.ps1 -Action scheduled
pwsh.exe -NoProfile -NonInteractive -File .\scripts\school-backup.ps1 -Action health
```

- 两条命令的 `-Directory` 均表示备份根目录，默认 `.local/school-backups`。自动副本和状态按校码分目录保存。手动 `backup`、`verify` 和 `restore` 仍直接使用传入目录。验证或恢复自动副本时，将 `-Directory` 设为含校码的实际子目录。
- 两端共用 `CAMPUS_BACKUP_HOUR` 和 `CAMPUS_BACKUP_RETENTION_DAYS`，默认为北京时间 2 点及保留 7 天。首次运行立即备份。同一校码目录内的并发任务由独占文件锁拦截。重复调用成功返回最近编号及 `created=False`，失败会以非零状态退出，下次调用重新尝试。清理异常会保留已完成的新备份，下一轮成功备份后重试清理。
- 将两条命令的非零退出码都纳入告警。健康检查不连接数据库，返回最近的编号、摘要和字节数，仅检查调度记录、时效及文件大小。另用 `verify` 认证内容并定期执行隔离恢复。

## 异地加密副本

使用 Node 22 以上的 [school-replica.mjs](../scripts/school-replica.mjs)。在学校批准的独立存储已挂载且核实挂载身份后运行。由每校单独的定时任务在自动备份成功后执行，禁止重叠。只向该任务注入校码 `CAMPUS_SCHOOL_CODE`、相应的 `CAMPUS_SCHOOL_BACKUP_KEY`、源根目录 `CAMPUS_BACKUP_ROOT`、目标根目录 `CAMPUS_REPLICA_ROOT`。根目录均须为已存在的绝对路径，互不嵌套，每个根目录下按校码分子目录。Windows 预设仅限运维账号的 ACL，Linux 要求目录属于当前账号且权限为 0700。

```sh
node scripts/school-replica.mjs
```

容器也可通过现有备份镜像单独执行。以下示例的受限环境文件只含校码与备份密钥。源卷预先存在，异地挂载已就绪，目标属于镜像的 mysql 用户。不要把密钥、数据库连接口令或备份管理文件混入镜像和异地存储。

```sh
docker volume inspect "${BACKUP_VOLUME:?}" >/dev/null
docker run --rm --network none --read-only --cap-drop ALL --no-healthcheck \
  --entrypoint /usr/local/bin/node --env-file /etc/smartoa/replica.env \
  -e CAMPUS_BACKUP_ROOT=/backups -e CAMPUS_REPLICA_ROOT=/mirror \
  -v "$BACKUP_VOLUME:/backups:ro" \
  --mount "type=bind,src=${REPLICA_MOUNT:?},dst=/mirror" \
  "${BACKUP_IMAGE:?}" /app/scripts/school-replica.mjs
```

脚本只接收最近 27 小时内健康的计划备份。复用原有认证和流式解压工具核对源与目标的校码、文件名、字节数和完整 SQL 摘要。只复制密文和本次验证标记 `.replica.json`，不传输数据库凭据、不生成明文备份。成功事件为 `school_replica_verified`。同名文件会再次认证，既不覆盖也不自动清理。失败退出码为 1，输出 `school_replica_failed`，加入值班告警。损坏或中断后保留原副本，先核查挂载和密钥，再由授权人员隔离损坏文件后重试，或使用下一次有效快照。

副本任务不负责远端存储的版本保护和保留期。由学校配置独立权限、容量与保管周期。用[运行监测](runtime-health.md)持续检查备份与副本的新鲜度。每次恢复演练记录快照时间、故障时刻、恢复后最后一笔已核实交易时间、业务恢复时间和账务差异，分别计算数据丢失窗口与停机时间。按学校目标再确定是否需要日志回放或托管快照。

## 离线校验和独立空库恢复

在受控恢复机仅注入原校码和对应备份密钥。无需源库地址、账号或口令。从异地副本还原时为两条命令指定相同的 `-Directory`。

```powershell
$id = Read-Host '请输入备份编号，不含文件扩展名'
.\scripts\school-backup.ps1 -Action verify -BackupId $id
.\scripts\school-backup.ps1 -Action restore -BackupId $id
```

`verify` 离线检查认证和解压，不访问数据库。`restore` 先完整验证，确认文件锁和本次新建实例身份后仅向隔离空库导入。视图所有者在导出时标准化为恢复账户，保留原有 SQL SECURITY 模式。还原后逐份复核原件和引用，并重新导出全库，比对 SQL 的 SHA-256。成功时返回 `RestoreId`、摘要、计数和耗时。若 `counts.deliverySchema` 为假，说明财务交接、责任人视图或维护记录表缺失。旧版备份仍可隔离恢复，使用当前应用前须核对并补齐迁移。工具没有覆盖原库、选用现有实例或切换线上服务的选项。

恢复尝试结束自动停机。目录 `.local/verification/school-restore/<RestoreId>/pilot/.local` 中含可读取的恢复数据，须按原库同等级保管，验收结束后按授权清理。若中途断电，使用对应编号执行 `.\scripts\mysql.ps1 -Action status -SchoolRestore <RestoreId>` 核对，确认归属后才用相同编号和 `-Action stop`。正式切换需另行授权，先停写并核对备份后新增业务、预算和归档记录，在隔离环境关闭外发消息，检查登录会话、任务重放及应用兼容性，确认回退路径后再切换。
