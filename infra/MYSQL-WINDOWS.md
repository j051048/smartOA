# Windows 本机 MySQL

仅用于本机开发库。学校独立 MySQL 的迁移与权限见[学校迁移说明](../contracts/schema-migrations.md)。[公司网关试跑](../contracts/company-coolify.md)使用独立的公司 SQLite 库，不运行本页命令。

适用于 PowerShell 7.2 及以上版本和 Windows x64。在项目根目录运行，全部可执行文件、数据及本地账号配置均放在已被 Git 忽略的 `.local` 中。不会注册 Windows 服务、修改系统 PATH 或连接已有 MySQL 实例。

```powershell
pwsh -NoProfile -File scripts/mysql.ps1 start
pwsh -NoProfile -File scripts/mysql.ps1 status
pwsh -NoProfile -File scripts/mysql.ps1 stop
```

使用 Docker Compose 的 MySQL 时，请保持本机实例停止或选择另一个端口。两种方式使用独立的数据目录。此脚本不管理 Redis。

## 安装和初始化

脚本从 [MySQL 官方渠道](https://dev.mysql.com/downloads/mysql/8.4.html?os=3) 获取 [8.4.13.1 LTS Windows x64 ZIP](https://cdn.mysql.com/Downloads/MySQL-8.4/mysql-8.4.13.1-winx64.zip)，在解压前验证固定的 SHA-256，并对比本地客户端、服务端与归档内对应文件。已缓存的完整包可离线使用。

本次安装核对了官网下载页公布的 MD5 值 `d05e97a33b1bb0f49d88f09447bc3f9c`，另将本机计算的 SHA-256 值 `b96b13299bd0e74deaf543ae77d7aea5dac57bfae24ae30902d8899912a43382` 固定到脚本。`mysqld.exe` 与 `mysql.exe` 的 Windows 数字签名均为 Oracle America, Inc.，本机验证有效。

| 位置 | 用途 |
| --- | --- |
| `.local/downloads/mysql-8.4.13.1-winx64.zip` | 官方 ZIP，大小 281,355,352 字节 |
| `.local/mysql-8.4.13.1-winx64/` | 独立程序目录 |
| `.local/mysql-instance/data/` | 本机实例的持久化数据 |
| `.local/mysql-instance/server.json` | 本机进程标识和启动时间，用于识别本脚本创建的进程 |
| `.local/mysql-local.json` | 本机连接配置和随机口令，请勿分享、打印或提交 |

首次启动只创建 `campus_office` 空库和仅限本机的 `campus_app` 账号。本脚本不执行 DDL。Java 使用 [local 配置](../apps/api/src/main/resources/application-local.yml)启动时，按清单初始化开发库。正式学校单独执行迁移并核对历史记录。启动后验证应用账号可以通过 TLS 登录目标数据库。只开放 `127.0.0.1:13306`，关闭 X Protocol。停止命令向已核对身份的实例发出受控关闭请求，保留数据。

Windows 下使用 [`--no-monitor`](https://dev.mysql.com/doc/refman/8.4/en/server-options.html#option_mysqld_no-monitor) 保持单进程运行，避开监控子进程对中文路径的截断。重启请依次运行脚本的 `stop` 与 `start`。客户端的 `@@version` 可能显示 `8.4.13`，完整更新版本以归档和服务器启动信息为准。

应用读取配置中的 `port`、`database`、`username` 和 `password`。管理口令 `rootPassword` 只供本机管理。账号文件仅限当前 Windows 用户，内容为本地明文配置，不能用作共享环境的密钥存储。若已有数据目录但凭据缺失，脚本会停止，避免覆盖已有数据。
