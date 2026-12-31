# 学校部署主机离线预检

适用于新装前的现场核查。Linux 新校安装由主机准备脚本和签名安装工具负责，本工具独立运行时只读检查，流程见[主机准备](linux-host.md)。请在学校目标机、使用将要执行交付的普通运维账户运行，并使用本机磁盘路径。首次可不带参数收集缺项，再用本校实际参数复查。示例为占位值，命令行不接受密码、令牌和私钥。

```sh
node scripts/school-host-check.mjs
node scripts/school-host-check.mjs --root /srv/school/releases --network school-private --port 18080 --db-host school-db --db-port 3306 --ca-file /srv/school/keys/db-ca.pem --json
node scripts/school-host-check.mjs --mode coolify --network school-private --db-host school-db --ca-file /srv/school/keys/db-ca.pem
node --test scripts/school-host-check.test.mjs
```

Windows 演练可用盘符绝对路径，Docker Desktop 需运行 Linux 容器。推荐在 Linux x86-64 目标机使用 Node.js 22 或 24。检测工具只读取本机状态，不拉镜像、不创建目录或网络、不占用端口，不发起 DNS、数据库或互联网连接，不修改部署配置。

本检查不判断 MySQL 实际补丁能否解析历史 SQL。现场仍须按[迁移说明](schema-migrations.md)检查数据库版本、TLS、账号和待执行脚本。公司网关健康、四项真实 AI 请求及微信真机也需另行验收。

## 判断结果

| 结果 | 现场处理 |
| --- | --- |
| 通过 `pass` | 只确认本项描述的可观测信息。容量采集成功仍须结合实际负载核算。 |
| 待核 `warn` | 可能缺少参数、权限、容量或需面板核对。逐项补证后再交付。 |
| 阻断 `fail` | 先按建议处理，再运行同一预检。不要清空已安装的目录。 |

命令退出码 0 表示无阻断，1 表示有阻断，2 表示参数解析或工具运行失败。退出码 0 仍可能有待核项。供向导调用的 `await inspectHost({mode,root,network,port,dbHost,dbPort,caFile})` 与 `--json` 返回相同结构，包含 `mode`、`ok`、`summary` 的三项计数和 `checks`。单项提供 `id`、`status`、`label`、`detail` 及可选 `fix`。报告不含输入路径、主机名、网络名称、证书内容或命令原始输出。参数可能进入本机进程列表和终端历史，避免传入敏感内容。

## 核查范围

- 新装目录复用[标准发布工具](school-release.md)的工程外路径检查。拒绝链接、非空目录和无权限的父目录。磁盘低于监控默认水位 2048 MiB 时提示，打包文件、Docker 存储、业务档案及备份要分别估算。
- Compose 默认检查回环 Web 端口 18080。Linux 只读本机 TCP 表，Windows 使用数字地址模式的 netstat。监听状态会变化，不能代替正式启动。若存在同号监听，先核对是否已经安装，再选择升级或改用空闲端口。
- Docker 仅接受本机 Unix 套接字和 Windows 本机命名管道。只读取上下文、引擎架构、Compose 插件版本和指定网络名称。查到同名网络后需核实成员和学校归属。
- MySQL 默认端口 3306。预检只查格式和本地 PEM CA 用途、有效期，剩余不足 30 天提示更新。现场仍须在私网以 `VERIFY_IDENTITY` 验证服务器身份，并按[容器交付契约](container-deployment.md)核对数据库权限、版本和备份恢复。
- Coolify 模式跳过 Compose 回环端口检查。请按[独立资源手册](../deploy/coolify.md)在面板逐项核对专用部署目标、Web 内部端口 80 和 HTTPS、API 私网别名 `smartoa-api`、数据库网络、持久卷及迁移和备份任务。本检查不登录面板，不推断代理或公网证书可用。
