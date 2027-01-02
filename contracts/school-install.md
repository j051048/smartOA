# 标准化安装说明

**新校自动建库。** 已收到学校专属 tar 且准备在 Ubuntu 24.04 新机自动建库，请直接打开 `06-Linux一键交付.html` 或阅读 `contracts/linux-delivery.md`。下文第 2 至 5 节是自备数据库与 Coolify 的手工路径，向导第二步须选择「Linux · 自备数据库」或「Windows 演练」。两条路径使用不同的来包格式，不要混用。

供新校现场运维使用。先打开工具包里的 `deploy/school-wizard.html`，选部署方式，下载计划。浏览器不连接学校服务器。以下示例使用校码 `zx01`，实际命令以向导生成的校码和目录为准。工具包不含某校的发行镜像、授权、私钥或数据库。

**收到升级包先核对版本。** 学校 API 成品已包含 PaddlePaddle、识别模型和中文字体，导入镜像后无需再装这三项。主机软件和证书仍按部署条件准备。RC4.3 要求安装工具能识别完整补丁号，旧工具不兼容时请公司提供已验证的配套版本。若由 Coolify 直接从源码构建，遇到依赖下载超时，请按 `deploy/coolify.md` 的构建超时排查步骤处理。

## 1　决定部署方式

| 现场条件 | 建议 | 运维责任 |
| --- | --- | --- |
| 一校一机，只运行校园 OA | Linux x86-64 + 本机 Docker + Compose v2 | 使用每校签名包和独立目录，由工具执行迁移、建校、启动和版本检查 |
| 学校已有 Coolify 团队和多个应用 | 复用面板，选择独立部署目标 | 手工核对容器、域名、网络、建校任务、授权、备份和版本，不生成 Compose 交付证明 |
| 无互联网或暂未开放域名 | 可在内网准备签名镜像、安装工具和密钥，先完成离线检测 | 核实镜像、数据库及系统依赖已就绪。待网络放通后再验收公司服务和微信 |

按本项目的交付方式，单独加一套面板会增加管理权限、面板更新和恢复工作。Coolify 自托管文档列出至少 2 核、2 GB 内存和 10 GB 磁盘，学校应用、数据库、OCR 及备份另行估算。[安装要求](https://coolify.io/docs/start-with-self-hosted)

面板可以接收 Compose 配置，但现有发行包还依赖本机回环端口、专用网络、按阶段执行的任务和签名回执。请勿直接粘贴发行包作为面板一键模板，也不要同时让面板和本工具管理相同的服务。[Coolify 的 Compose 说明](https://coolify.io/docs/applications/builds/docker-compose)

## 2　现场准备

- 由校方确认校码、正式校名、管理员工号、域名、服务范围、备份地点和维护窗口。已有学校请按 `contracts/school-release.md` 走接管或升级，不能再次建校。
- 由运维安装 Linux、Node.js 22 或 24、Docker 和 Compose 插件。使用与实际部署相同的本地账号，先运行 `node scripts/school-host-check.mjs`。允许无参数收集缺项。自备数据库路径由现场运维负责系统软件、数据库和证书，端口开放由校方审批。
- DBA 在 MySQL 8.4 建空库 `campus_zx01`，字符集 utf8mb4，排序规则 utf8mb4_0900_ai_ci。准备本校独立 Docker 网络、容器可解析且与证书匹配的数据库名、证书链和授权来源网段。核对各账号未被旧系统使用。
- 核对 MySQL 具体补丁与迁移工具。8.4.7 无法解析迁移 005，隔离演练已验证 8.4.13。主机离线检查不会连接数据库，安装前还需按 `contracts/schema-migrations.md` 完成实际库的预检。
- 公司按本校签发当月授权和正式 Docker 新装交付单。校方从可信渠道独立核验工具包、交付单 SHA-256 及两把公钥指纹。发行包与公钥分开传递。不要从来包执行程序。
- 只经学校 HTTPS 入口开放 Web。管理入口限校方管理网或经授权的 VPN。操作系统、Docker 和面板端口交由学校核对实际访问范围。[Coolify 防火墙说明](https://coolify.io/docs/core/infrastructure/servers/firewall)

## 3　生成文件

在个人电脑双击向导。填入向导要求的校码、数据库地址、网络等信息。校码使用 3 至 32 位小写字母、数字和下划线，以字母开头。计划中没有密码，但包含内网标识，请留在校方。

把学校工具包解压至独立目录，例如 `/opt/smartoa-tools`。将 `site.json` 放在工具包之外的本校专属目录，例如 `/srv/smartoa/zx01`。Linux 学校目录设为 0700，配置文件设为 0600。Windows 演练使用本地盘同名校码目录并限制 ACL。以下命令都在工具包根目录运行。

```sh
node scripts/school-install.mjs init --plan /srv/smartoa/zx01/site.json --confirm zx01
```

| 相对校码目录 | 谁来提供 |
| --- | --- |
| `trust/db-ca.pem` | DBA 提供的可信 CA 链，不含私钥 |
| `trust/license.pub` 和 `trust/release.pub` | 授权验签和发行验签两把独立的 Ed25519 公钥 |
| `incoming/handoff.json` | 本校交付单原件，独立摘要已填入向导，禁止重排 JSON |
| `incoming/bundle/` | 已解压的四镜像签名发行包，此层直接看到 manifest.json、签名和四个镜像 |

```sh
node scripts/school-install.mjs prepare --plan /srv/smartoa/zx01/site.json --confirm zx01
```

签名路径通过校码、交付单、授权及发行包核验后生成 `config/runtime.env` 和 `config/jobs.env`。程序随机生成业务、迁移、备份和初始管理员口令及备份加密密钥。请立刻把备份密钥与备份分开托管，单独交接初始口令。不得截图或把两个文件发给公司。重复生成会拒绝覆盖。

在 `jobs.env` 填写以下四项。保留变量名前缀 `CAMPUS_SCHOOL_`。一行一项，含空格或美元符的值用单引号包裹，不支持包含单引号的值。

| 变量后缀 | 填写依据 |
| --- | --- |
| DB_ADMIN_USER | 本次建库授权所用的独立 MySQL 管理账号 |
| DB_ADMIN_PASSWORD | 由 DBA 在学校填入，禁止通过命令参数传递 |
| DB_ACCOUNT_HOST | 实际数据库访问来源 IP 或网段，例如 172.19.0.0/24。勿照抄或填全网通配符 |
| ADMIN_NAME | 首位校方管理员真实姓名，账号取自计划 |

**Coolify 分支**仅准备 CA 和常驻 API 草稿 `config/api.env.example`。另行核实并只读挂载授权公钥，独立管理初始账号、迁移、备份和密钥。按 `deploy/coolify.md` 把 API、Web 和 MySQL 放入同校私网，API 别名设为 `smartoa-api`。只向 Web 分配域名。完成下一节主机检测后，跳过自动安装命令，按面板手册部署、人工验收并登记交付。

## 4　检测与正式安装

```sh
node scripts/school-install.mjs check --plan /srv/smartoa/zx01/site.json --report
```

将校码目录内最新的 `inspection-时间戳.json` 载入向导。报告只用于判断缺项，不能授权安装。去掉 `--report` 可只读检查。退出码 0 表示没有已知阻断，1 表示存在阻断，2 表示命令或操作异常。报告中存在黄色提示仍需人工核实。

- 确认 CA 和授权公钥宿主机文件可被容器用户只读访问。不要放宽私钥或环境文件权限。
- 检测覆盖本机、网络、CA、目录、端口和 Docker。签名路径还核验交付材料，条件齐全时解析 Compose。预检不连接数据库，不证明口令、证书主机名、镜像启动或外部域名可用。
- 数据库网段、时钟、Docker 存储、附件增长空间、异机备份与恢复演练由现场人员核准。完成正式变更授权后才执行下行命令。

```sh
node scripts/school-install.mjs install --plan /srv/smartoa/zx01/site.json --confirm zx01
```

安装重新检测并验签，加载镜像，准备账户，迁移，核对权限，初始化，启动服务，核对 Web 与 API 版本。成功后保留 `live/`，在 `receipts/` 生成 `deployment.json` 和 `license.json`。不得在该目录重新跑空库安装，升级沿用原 `live/` 和 `config/`。

## 5　异常续办

| 提示或现象 | 处理 |
| --- | --- |
| 摘要、授权或发行包不符 | 独立核对月份、校码、公钥、包版本和交付单原件。不要跳过验签 |
| 未找到本机引擎 | 检查当前账号权限和 Docker 本地上下文。不要将 Docker 端口开放到公网 |
| 无法生成配置或已有同名目录 | 先核对旧文件来源。保留原始密钥与备份，无需重复 prepare |
| 安装中断、证明或授权缺失 | 暂停重复建校，记录最后成功步骤。按下方原单续办，禁止清空数据库或手改状态文件 |

发生部分写入时，由授权运维核对 `live/state.json` 的检查点与实际库状态。以下为同校同单 Linux 示例。把 `HASH` 替换为已独立核实的摘要。仅有未完成操作且确认可以续办时追加 `--resume`。已成功但缺证明时不加该选项。跨月先联系签发方核实。

```sh
s=/srv/smartoa/zx01
node scripts/school-delivery.mjs deploy --school zx01 --handoff "$s/incoming/handoff.json" --sha256 HASH --license-public "$s/trust/license.pub" --public "$s/trust/release.pub" --root "$s/live" --bundle "$s/incoming/bundle" --config "$s/config" --apply --confirm zx01 --proof "$s/receipts/deployment.json" --resume
```

若仅缺独立授权文件，用 `school-delivery.mjs extract` 及原交付单核验参数单独导出。详细参数见 `node scripts/school-delivery.mjs --help`。

## 6　交付和留证

1. 校方通过正式 HTTPS 入口核对校名和版本，首次登录改密。随后按管理员手册完成人员、审批、制度和预算。收回一次性凭据，不交给常驻 API。
2. 签名路径在「AI 用量与账单 → 授权与充值 → 学校交付验收」选择交付单、部署证明及独立摘要。先预检再确认，下载回执并独立核实来源。仅导入套餐时才单独使用授权原件。
3. 用校方批准的试办事项核对申请、退回、补件、四级审批、归档、付款与入账。交接备份、异机恢复记录、责任人、维护窗口和售后渠道。域名、微信、网关或恢复未实测的项目逐项列为待验。
