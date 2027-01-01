# Linux 一键交付与现场验收

适用于学校独占的 Ubuntu Server 24.04 LTS x86-64 主机，使用 systemd、本机 Docker 和新建 MySQL 8.4。一个学校一个实例。本文校码 `zx01`、域名、人员及路径均为示例。命令中所有校码必须一致。V9 是工具批次，应用和数据库版本取自签名清单。

发布前先看源码中的 `contracts/linux-release-lab.md` 核对双 WSL 验收范围。RC4.1 的中文 PDF 样例挂载仍会被冷构建脚本拒绝，需单列待验。固定试办校的单机操作见 `contracts/linux-lab.md`。这两种演练使用合成数据。学校现场按下文使用正式密钥和学校专属包。

## 1　先分清三个包

| 来源 | 文件 | 用途 |
| --- | --- | --- |
| 公司发布人员 | 与本次应用和清单格式兼容的学校安装与运维工具 | 先用独立渠道的 SHA-256 核实，将工具解压到 `/opt/smartoa-tools`。内含向导、可信脚本和校方手册 |
| 公司运营后台 | 本校正式交付 tar | 原件交接。新装包带当月交付单、API、Web、迁移、备份和 MySQL 五份镜像。升级包保留现有数据库，只交付四个应用镜像 |
| 公司运营人员 | 客户演示数据 V9.zip | 仅用于演示库，严禁导入真实学校。公司运营中心 ZIP 不交到学校 |

另行取得**独立的发行公钥、授权公钥与交付单 SHA-256**。分别核实公钥指纹。摘要是交付单 JSON 原件的摘要，不能用整个 tar 或 ZIP 的摘要代替。校方不接收任何签发私钥。

**先核对工具版本。** 仓库中的学校安装工具 V9、V10 旧 ZIP 只接受单段 RC 号。RC4.1 交付前用兼容工具验证完整版本号和签名清单。可按完整源码中的 `contracts/rc4.1-delivery.md` 离线检查。不能通过改清单或重命名旧包解决。

**到校无需重新下载 OCR。** PaddlePaddle、模型和中文字体随 API 一起导入。公司构建机的缓存和未来共用基础镜像见完整源码中的 `contracts/linux-ocr-image.md`。校方无需单独部署 OCR 容器，主机软件源、证书及外部服务仍按现场条件准备。

**签发前确认 MySQL 补丁。** 已签发的 MySQL 镜像库会被重复使用，`--with-mysql` 不保证刷新旧镜像。记录实际镜像摘要和补丁号，核实迁移工具已包含 005 语法预检。8.4.7 无法通过该检查，8.4.13 已在隔离环境验证。遇到不兼容时先暂停签发，按 `contracts/schema-migrations.md` 核实，禁止手改历史 SQL 或仅凭 `mysql:8.4` 标签放行。

**公司发布人员**在已完成构建验收、已提交且工作区干净的源码根目录执行下方示例。发行密钥在安全构建环境内，发行库位于工程外。初次生成密钥、版本基线和签名要求详见 `contracts/school-release.md`。公司运营站按 `contracts/company-school-package.md` 只读挂载发行库和公钥。不要在运营站放发行私钥。

```sh
node scripts/release-baseline.mjs --clean
node scripts/school-issue.mjs --root /release/library --school zx01 --sequence 1 --private /vault/release.pem --public /vault/release.pub --build --with-mysql
```

将输出的已验证版本对象交给运营，在该校合同、当月授权复核后创建对应交付单，选择正式安装并下载学校专属包。构建机需要可信基础镜像和依赖来源。首次 `--with-mysql` 配合 `--build` 拉取 MySQL 8.4，已有签名 MySQL 库会复核并复用。省略 `--build` 仅导出已按对应校码和提交标识生成的本机镜像。镜像导出使用 Docker 的归档机制。[Docker 镜像导出](https://docs.docker.com/reference/cli/docker/image/save/)

## 2　校内服务器准备

1. 校方确认这是新校空白主机。已有数据库、原版 OA 或 Coolify 的学校，改用 `04-标准化安装说明.html` 中的自备数据库或面板路径。禁止在已有业务库上重复建校。
2. 准备空间，按实际 tar 大小预留原件、验签暂存和已安装副本，再计入 Docker 镜像、解压层、MySQL、档案和备份空间。为备份准备另一台恢复机和独立保管的备份密钥。
3. 在电脑打开 `deploy/school-wizard.html`。选 Docker Compose，输入校码、本校独占的新网络名（如 `zx01-private`）、MySQL 私网别名（如 `mysql.school.lan`）、端口 3306、管理员工号及独立摘要。Web 默认 18080 回环端口。下载 `site.json`，选择「Ubuntu 24.04 · 自动建库」。
4. 用有授权的运维账号创建以下目录，并在校内安全传输后存放下表中的文件。正式服务器上的工具目录、计划目录和父目录应由可信管理员控制，避免符号链接和他人写入权限。

```sh
sudo install -d -m 0700 /srv/smartoa/zx01 /srv/smartoa/zx01/trust
cd /opt/smartoa-tools
bash scripts/linux-host-bootstrap.sh --offline --school zx01
```

最后一条只读列出缺少的依赖。新机缺依赖会返回非零，先确认允许的软件源。无需先手工启动 Web 或数据库。

| 校内绝对路径 | 内容 |
| --- | --- |
| `/srv/smartoa/zx01/site.json` | 安装计划。保持校码及学校目录名一致 |
| `/srv/smartoa/zx01/new.tar` | 本校新装包，改名保存，不手动解压 |
| `/srv/smartoa/zx01/trust/release.pub` | 发行公钥 |
| `/srv/smartoa/zx01/trust/license.pub` | 商业授权公钥 |

## 3　安装新校

以下命令会修改系统并启动服务。先核准维护窗口、软件源、校码、目标主机和可信材料。将姓名换成实际初始管理员，工号取自向导。所有命令在学校工具包根目录执行。

```sh
sudo bash scripts/school-linux.sh install --plan /srv/smartoa/zx01/site.json --archive /srv/smartoa/zx01/new.tar --name '林老师' --apply --confirm zx01
```

- **联网准备主机**。上面的命令先通过系统软件源和限定签名源准备依赖，启用本机 Docker。主机依赖阶段在 Node 验签前执行。需要先验签时，可在已有 Node.js 24 的受信主机执行同一命令，删去 `--apply --confirm zx01`。该预演只暂存并验签发行材料，不更改数据库。
- **隔离网络**。提前在基础系统装好 Node.js 22 或 24、Docker、Compose v2、OpenSSL、Nginx、Certbot、系统 CA 和 tar。安装命令追加 `--offline`。离线模式不从软件源补包，也不进行公网证书申请。发行 tar 包含运行镜像，不含操作系统软件仓库。
- **自动步骤**。工具核对交付单和本校版本，校验五份镜像，生成校内独立凭据和数据库 CA，准备专网、数据卷及空库，经加密连接校验数据库身份，完成权限配置、迁移、开校、Web、API 及备份服务启动，版本正确后写入部署证明。详细主机约束见 `contracts/linux-host.md`。
- **保管凭据**。首次成功后通过校内保密渠道把 `config/jobs.env` 内初始口令交给管理员。首次登录立即改密，数据库管理与迁移凭据限制在校内任务使用。`config/runtime.env` 内备份密钥必须和备份文件分开托管。`mysql/` 包含数据库私有材料。不要提交这些文件或发给公司。

## 4　启用 HTTPS 与自动续期

确认 DNS 指向学校代理，公网 80 可供 HTTP-01 验证，443 用于正式访问。已有入口不能重复占用同一域名。禁止直接对公网开放数据库、API、Docker 和管理面板。[验证端口说明](https://letsencrypt.org/docs/challenge-types/)

**由校方先阅读并同意证书机构条款**。以下命令使用真实域名和联系邮箱，申请公网证书、校验代理、启用定时续期并运行续期演练。学校没有公网入口时，保留内网服务，按校方制度接入内网证书或自有代理。

```sh
sudo bash scripts/school-linux.sh https --plan /srv/smartoa/zx01/site.json --domain oa.school.edu --email ops@school.edu --accept-terms --renew-test --apply --confirm zx01
sudo systemctl list-timers certbot.timer
sudo nginx -t
```

若 DNS 和条款已就绪，首次安装命令也可直接追加 `--domain oa.school.edu --email ops@school.edu --accept-terms --renew-test`。续期成功时仅在本校证书路径匹配、Nginx 配置检查通过后重载。核对实际到期日及定时器上次运行状态。续期指令成功不一定发生了换证。[Certbot 续期和部署钩子](https://eff-certbot.readthedocs.io/en/stable/using.html)

## 5　首次签收和备份恢复

1. 经 HTTPS 登录，确认校名、Web 与 API 版本、管理员改密。按 `01-学校管理员使用手册.html` 导入组织人员，核对审批分工、制度和预算。
2. 校方在「AI 用量与账单 → 授权与充值 → 学校交付验收」上传 `incoming/handoff.json` 和 `receipts/deployment.json`，输入交付单独立摘要。先预检再确认。下载验收回执，另渠道核对回执摘要，由公司在原单签收。单独授权文件在 `receipts/license.json`。
3. 用获批试办事项完成退回补件、四级审批、归档、付款和四方对账。微信、推理、客服与告警分别验证，不能拿本机成功代替外部联调。
4. 对已安装学校执行下方命令。它会产生新的加密备份、验证摘要，并将备份恢复至新的禁网卷。用恢复后 SQL、对象统计及原始备份摘要交叉核对。不会切换在线数据库。

```sh
sudo bash scripts/school-linux.sh drill --plan /srv/smartoa/zx01/site.json --apply --confirm zx01
```

证明在 `receipts/drill-*.json`，含版本、快照标识、摘要、隔离卷名及耗时。隔离卷包含恢复数据，按校方受控保管及到期销毁。异机灾备还须独立转移加密备份、在隔离目标还原并复核档案原件、最近增量及实际恢复时长，按 `contracts/school-operations.md` 记录。原库和新库不得同时对外写入。

## 6　升级、回退和故障处理

先暂停业务写入，确认维护窗口、异机恢复证据和增量核对。公司构建更高序号的已签名版本，按原校码签发升级单。保留原计划和校内密钥。把升级 tar 放入校码目录，下面示例中的 HASH 替换为本次升级交付单独立摘要。

```sh
sudo bash scripts/school-linux.sh upgrade --plan /srv/smartoa/zx01/site.json --archive /srv/smartoa/zx01/update.tar --sha256 HASH --apply --confirm zx01
```

升级先校验版本、镜像及迁移历史，用原版本生成并复查恢复点，再迁移和启动。证明在 `receipts/upgrade-摘要.json`，对应原件在 `update-摘要/handoff.json`。校方重新核对版本、签收和核心业务，确认后开放写入。

**只在批准回退时执行以下命令之一**。上一版本与当前数据库结构、迁移摘要必须兼容。跨结构失败先隔离恢复并核对增量，不做反向 DDL。

```sh
# 已成功升级，需要回退至上一兼容版本
sudo bash scripts/school-linux.sh rollback --plan /srv/smartoa/zx01/site.json --apply --confirm zx01
# 升级尚未完成，撤销本次中断的兼容升级
sudo bash scripts/school-linux.sh rollback --plan /srv/smartoa/zx01/site.json --cancel-upgrade --apply --confirm zx01
```

| 现象 | 先做什么 |
| --- | --- |
| 验签失败 | 核对校码、原件、授权月份、摘要和两把独立公钥，保留异常原件 |
| 首次建库失败 | 核实 Docker、网段、证书和卷归属，不删库或复用其他校的卷 |
| 服务切换中断 | 核对 `live/state.json`、容器和实际库状态。确认无并行任务且可以续办，使用原命令、原交付单加 `--resume`。跨月中断先联系签发方 |
| HTTPS 失败 | 只执行 https 子命令重试，勿重装已开通学校。核对 DNS、证书、监听和 Nginx 配置 |
| 回退成功 | 核对当前版本和最近业务，登记结果。后续重新发布必须使用更高序号的新包 |

一校同一时间只执行一项变更。疑似断电留下锁文件时先确认任务状态和恢复方案，禁止自动清锁。售后只提交脱敏步骤、时间、校码、版本和异常提示。
