# 单校 HTTPS 与备份恢复

配合[独立学校部署](school-deployment.md)使用。环境为 Windows x64、PowerShell 7.2 以上、Node.js 22 以上和本机 MySQL 8.4。备份工具复用 `scripts/mysql.ps1` 校验过的离线 MySQL 客户端、服务端和端口归属检查。演练、备份、验证和恢复均在单独的 PowerShell 进程执行。下面以仓库根目录为工作目录。

## 先做离线验收

准备已编译的 Web 目录、Maven 离线缓存、JDK 和 `.local/downloads/mysql-8.4.13.1-winx64.zip`。在专用测试机执行以下命令。

```powershell
.\scripts\school-check.ps1 -Build -Operations
```

可加 `-WebRoot` 指定独立的 Web 编译目录，默认 `apps/web/dist`。演练只用随机新库和合成样本，不需要学校账号。端口被占用时应先检查占用者，勿停止其他项目或已有服务。

1. 在 13386 和 18286 验证建校、模块开关和重启。用内存中短期签发的 `school.test` 证书启动 18486，测试客户端只在本次请求信任该证书，无需安装根证书、改 hosts 或关闭验证。
2. 验证错误域名、不受信证书、跨域、私有文件访问、过大请求及匿名访问会被拒绝。经 HTTPS 建立合成教师，测试角色隔离、PDF 上传、下载内容、越权读取与注销。
3. 停止本次 API，使用仅具备 SELECT 和 SHOW VIEW 的账号加密备份。故意换校码、换密钥和修改副本，验证均被拒绝。再向端口 13396 的新空库恢复，复查所有上传原件、模块历史、全库导出摘要与初始 PDF 摘要。
4. 验收结束自动停止本次进程，保留隔离演练目录。验收密钥只在本次进程内有效。这项测试不接入真实学校、微信、域名或公网证书。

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
- 覆盖本项目的表结构、数据、视图和库内上传原件。先校验学校、InnoDB、原件长度、SHA-256 和报账附件引用，再通过单事务导出、gzip 压缩及 AES-256-GCM 加密，回读校验后才发布成品。校码和编号参与认证。导出期间避免迁移和结构变更，需精确对账时暂停写入后再备份。统计来自导出前的检查，在并发写入时可能与恢复时数量略有不同。
- 备份失败不使用残留的 `.partial`。按校方要求安排定时任务、失败告警、加密异地副本和定期恢复演练，另行保管部署包、配置、微信凭证、数据库授权、证书及密钥。本工具不含增量日志或按时间点恢复。

## 离线校验和独立空库恢复

在受控恢复机仅注入原校码和对应备份密钥。无需源库地址、账号或口令。从异地副本还原时为两条命令指定相同的 `-Directory`。

```powershell
$id = Read-Host '请输入备份编号，不含文件扩展名'
.\scripts\school-backup.ps1 -Action verify -BackupId $id
.\scripts\school-backup.ps1 -Action restore -BackupId $id
```

`verify` 离线检查认证和解压，不访问数据库。`restore` 先完整验证，确认文件锁和本次新建实例身份后仅向隔离空库导入。视图所有者在导出时标准化为恢复账户，保留原有 SQL SECURITY 模式。还原后逐份复核原件和引用，并重新导出全库，比对 SQL 的 SHA-256。成功时返回 `RestoreId`、摘要、计数和耗时。工具没有覆盖原库、选用现有实例或切换线上服务的选项。

恢复尝试结束自动停机。目录 `.local/verification/school-restore/<RestoreId>/pilot/.local` 中含可读取的恢复数据，须按原库同等级保管，验收结束后按授权清理。若中途断电，使用对应编号执行 `.\scripts\mysql.ps1 -Action status -SchoolRestore <RestoreId>` 核对，确认归属后才用相同编号和 `-Action stop`。正式切换需另行授权，先停写并核对备份后新增业务、预算和归档记录，在隔离环境关闭外发消息，检查登录会话、任务重放及应用兼容性，确认回退路径后再切换。
