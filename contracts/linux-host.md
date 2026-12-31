# Linux 新校主机和 MySQL 准备

适用于独立的 Ubuntu Server 24.04 LTS x86-64 主机、单校单实例、Docker 本机默认套接字和 systemd。校方审批通过后由主机管理员执行变更。已托管 MySQL 的学校保留 DBA 管理模式，跳过自动建库。不要对存量业务库、共享面板、现有部署或备份恢复目标执行首次建库。

## 1　主机依赖

进入已独立核实来源的学校工具包根目录，将示例中的 `zx01` 全部换成本校校码。在服务器先只读检查。

```sh
bash scripts/linux-host-bootstrap.sh --school zx01 --offline
```

返回 0 表示依赖和本地引擎检查通过。缺软件或 Docker 未就绪返回 1。参数错误、系统不匹配、授权不足会中止。Ubuntu 22.04 只支持上面的离线只读检查。项目的发布前演练使用 Ubuntu 24.04 的 WSL 实例，生产主机仍需独立验收。

新服务器允许访问已核准的软件源时，在维护窗口执行以下命令。在线模式会安装缺少的依赖并启用 Docker，安装系统软件包也可能启动其自带服务。请提前检查防火墙、端口、现有软件源和变更审批。

```sh
sudo bash scripts/linux-host-bootstrap.sh --school zx01 --apply --confirm zx01
```

- 使用学校核准的 Ubuntu APT 签名源，需要启用 universe。新装 Docker 使用 [docker.io](https://packages.ubuntu.com/noble/docker.io) 与 [docker-compose-v2](https://packages.ubuntu.com/noble/docker-compose-v2)。已有独立 Docker 发行版时沿用匹配的 Compose 插件。不会自动卸载冲突的软件包。
- 接受 Node.js 22 或 24。缺失时参照 [NodeSource 24 安装来源](https://github.com/nodesource/distributions/blob/master/scripts/deb/setup_24.x)，经 HTTPS 获取公开仓库密钥，使用仅针对该源的 Signed-By 和 APT 包签名验证。若已有工具管理的密钥或源文件变更则停止。遇到旧版 Node 冲突时请现场先审查原有业务，建议预装合适版本。
- 同步检查 OpenSSL、CA 证书、tar、Nginx 与 Certbot。无公网时由校方从可信镜像或内网签名源预装全部依赖，包含 systemd 和正常工作的本地 Docker。然后添加 `--offline` 运行上面的确认命令。该参数阻止软件包联网安装。不会离线申领公网证书，正式域名与续期另行验收。
- 使用前核定本机磁盘、镜像缓存、档案增长和备份容量。Docker 使用本机默认 Unix 套接字，不要求开放远程 Docker 管理端口。

## 2　准备校方文件

使用安装向导生成 `site.json`，确认 `mode=compose`，数据库端口 3306，主机名使用未占用的内网 DNS 名，例如 `mysql.zx01.internal`。该名会成为私网别名和数据库证书的 SAN。网络名按校独占，例如 `zx01-private`。新建模式要求同名网络、卷、容器、数据库 CA 和安装根目录均不存在。

使用 V9 一键安装时，由 `scripts/school-linux.sh` 和 `scripts/school-linux.mjs` 调用既有工具完成建目录、验签、生成配置和写入管理员姓名，无需提前手工运行 `prepare`。仅在分步排查时，确认 `config/jobs.env` 已填入首位管理员姓名，保留生成的账号与独立密码，首次建库前将数据库管理员账号、管理员密码和授权来源三项留空。自动建库模式无需提前放置数据库 CA。独立核对授权公钥和发行公钥，不要把私钥交给学校。校码目录与私有配置使用 0700 / 0600 权限。

## 3　独立复核或执行建库

常规安装由交付入口串联执行。本节供分步排查。MySQL 必须是校方已核实并通过离线发行流程导入的官方 Linux amd64 MySQL 8.4 镜像，使用独立确认的镜像 ID，不能填标签或归档文件的 SHA-256。工具只用本地镜像，不自动拉取。下例将 IMAGE 替换为 `sha256:` 加 64 位十六进制镜像 ID。

```sh
sudo node scripts/linux-host-mysql.mjs --plan /srv/smartoa/zx01/site.json --image IMAGE
sudo node scripts/linux-host-mysql.mjs --plan /srv/smartoa/zx01/site.json --image IMAGE --apply --confirm zx01
```

首行只读预演，检查本校计划、待写任务配置、镜像、套接字和资源冲突。第二行会执行以下操作。

1. 建立校内数据库 CA 和仅包含本校 DNS 名的服务端证书。生成的 `trust/db-ca.pem` 提供给原有 Compose 任务。数据库必须使用加密连接，客户端用 VERIFY_IDENTITY 核对身份。数据库证书单独管理，独立于公网 HTTPS 自动续期。
2. 创建本校内部 bridge 网络、`smartoa-zx01-mysql-data` 具名卷及受限的临时初始化容器。初始化使用 [官方 8.4 入口](https://github.com/docker-library/mysql/blob/master/8.4/docker-entrypoint.sh)，root 仅允许本地连接，临时容器无网络。先核对版本和校码库为空，再按该专网来源网段配置部署账号。部署账号可创建数据库用户并为该校表授权，[权限复核](https://dev.mysql.com/doc/refman/8.4/en/show-grants.html)需要读取 MySQL 系统授权信息。它只能用于部署作业。
3. 临时容器退出后以同一具名卷启动 `smartoa-zx01-mysql`。常驻容器不挂载 root 或部署口令，不向主机发布数据库端口。使用独立容器从私网核对证书、数据库名、加密配置和空库状态。全部通过后，原子写入 `jobs.env` 的三个数据库字段。继续运行标准交付预检、迁移和初始化。

## 4　重试、维护与恢复

- `ready` 表示新库准备完成。以相同计划和镜像重新检查，资源身份及配置未变时返回 `already_ready`，不会重复创建数据库、修改密码或重启服务。完成学校正式安装后应使用交付升级和常规健康检查流程，不能把新装预检代替在用系统巡检。
- 同名资源、错误镜像、证书冲突、已有非空库或归属标记不符时停止。故障时保留目录、卷和检查点。若创建记录完整，原计划可继续同一台机器上的未完成步骤。对断电残留的 `.school-db-init`、临时容器或未完成证书目录，先由现场管理员确认操作进程、资源归属、备份和最后完成的步骤，再处置。不要删除卷或以新计划覆盖旧路径。
- 校码目录的 `mysql/` 包含 CA 私钥、数据库服务端私钥、root 及部署凭据、资源登记。仅限校方授权 DBA 保管。配置和备份密钥分开加密托管，禁止粘贴至日志、工单或公司后台。正式主机使用官方镜像的 mysql 用户 UID 999 和常规 rootful Docker，用户命名空间重映射、无根 Docker 或自制镜像请走 DBA 模式。
- 服务端证书默认 730 天、校内 CA 3650 天，交接时登记到期日。提前在维护窗口单独完成数据库证书更新并验证客户端，变更后保留交付版本与 CA 记录。数据库持久卷不能替代备份，另做异机加密恢复、原件核对和故障回退演练。
