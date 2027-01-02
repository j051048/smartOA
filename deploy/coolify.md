# Coolify 部署手册（独立 Dockerfile 资源）

本手册面向在 Coolify 上把 **Web、API、MySQL 作为独立资源**部署的运维人员。部署契约、数据库角色和 Compose 命令仍以[容器交付契约](../contracts/container-deployment.md)为准；本手册只补充 Coolify 路线。

**已有学校只接入公司 AI 时**，先核对现有版本、数据与备份，直接阅读下方「接入公司 AI 网关」。不要重走新校授权、建库、迁移、初始化或整栈部署。四场景试跑包配套的后台经 SSH 本地转发访问。已有正式私网后台继续使用原入口。公司管理地址不能填作学校网关地址。

Coolify 的 Dockerfile 应用不会读取 `deploy/compose.*.yml` 里的 `${VAR:-default}` 默认值、`${VAR:?}` 必填提示或外部密钥。**必须在 Coolify 应用的 Environment Variables 页面直接配置 API 运行所需变量**，否则 API 容器会在启动时被 `container_api.py` 拒绝。仓库中的 Compose 文件面向 Docker Compose CLI（外部数据库网络、本机回环 Web 端口、jobs profile），不要把它们当作 Coolify 的整栈一键模板。

## 商业授权与首次安装

商业学校需要通过独立渠道核对授权公钥指纹。把校方保存的 `trust/license.pub` 作为**只读文件**挂到常驻 API 的 `/run/secrets/campus-license-public`，确保容器用户能读取。设置 `CAMPUS_LICENSE_PUBLIC_KEY_FILE=/run/secrets/campus-license-public`。仅接受单个 Ed25519 PEM 公钥，不能使用发行公钥或私钥。缺少或损坏的公钥可能不影响登录，必须另外验证「AI 用量与账单 → 授权与充值」能核对本校当月授权。

学校工具包内打开 `deploy/school-wizard.html` 选择 Coolify 可生成常驻 API 草稿。管理员账号和密码由独立建校任务设置。该路径请独立交接授权原件，人工核对版本和签收，不生成 Compose 自动部署证明。

## 1. 资源与网络

| Coolify 资源 | 构建 / 镜像 | 端口与域名 | 说明 |
| --- | --- | --- | --- |
| API 应用 | 仓库根目录，Dockerfile `deploy/Dockerfile.api` | 容器端口 8080；**不配置域名、不发布宿主端口** | 入口 [`container_api.py`](container_api.py) 强制监听 `0.0.0.0:8080`，并按 `CAMPUS_ENV` 选择 demo/school profile |
| Web 应用 | 仓库根目录，Dockerfile `deploy/Dockerfile.web` | 容器端口 80；给 Web 配置 HTTPS 域名并指向端口 80 | Nginx 将 `/api/` 反向代理到 `smartoa-api:8080` |
| MySQL | MySQL 8.4（Coolify 数据库资源或校方托管实例） | 3306 仅内网，**不开放公网端口** | demo 与正式学校必须使用不同实例和账号 |

- API、Web、MySQL 必须位于**同一所学校的专用 Docker 网络**。在 API 应用的网络设置（Network）中把网络别名（Network Alias）设为 `smartoa-api`；Web 的 `deploy/nginx.conf` 依赖这个名字。API 和 MySQL 都不应分配公共域名。
- 不要让多所学校共用同一个带有 `smartoa-api` 别名的网络。多校共用一台 Coolify 服务器时，按 Coolify 的 Destinations（一个 destination 对应一个 Docker 网络）为每所学校建立独立网络并把三个资源放到该校 destination；如果当前版本的 Coolify Proxy 无法路由非默认 destination 上的 Web，应改为**一校一台服务器或一校一个 Coolify 实例**，并先验证 Web 域名可访问。
- Web 通过在 Coolify 配置的域名提供 PWA 与 `/api/` 同源访问；HTTPS 由 Coolify 代理终止，API 和 MySQL 端口不对公网暴露。

## 2. API 环境变量

模板是给 **Coolify 环境变量编辑器**使用的纯 `KEY=value` 文本，不是 shell 脚本；不要把值包在引号里。复制时只复制所需模板，不要把两个模板混在一起。

### 独立演示环境

使用 [`coolify.demo.env.example`](coolify.demo.env.example)，只配置：

- `CAMPUS_ENV=demo`
- `CAMPUS_DEMO_DB_HOST`：Coolify 内网中**专用** MySQL 资源的主机名，不能用 `127.0.0.1` / `localhost`
- `CAMPUS_DEMO_DB_PORT=3306`
- `CAMPUS_MYSQL_PASSWORD`：演示库 `campus_office` 的应用账号 `campus_app` 的密码
- `CAMPUS_OCR_REUSE_MODEL=true`（演示与学校 API 均适用。内存紧张时可设为 `false`，重启 API 后生效）
- `CAMPUS_OCR_MAX_CONCURRENCY=1`（默认值，按机器容量调整）

演示库由 API 启动时自动建表和写入合成数据，必须使用独立、可丢弃的数据库。演示 API 不允许出现任何 `CAMPUS_SCHOOL_*`、`CAMPUS_WECHAT_*`、`CAMPUS_OFFICIAL_*`、`CAMPUS_AI_*`、`CAMPUS_COMPANY_AI_*` 或 `CAMPUS_ADMIN_TOTP_*` 变量。请勿复用正式学校库或正式微信凭据。

### 正式学校（常驻 API）

使用 [`coolify.school.env.example`](coolify.school.env.example)。必须填写的常驻变量：

| 变量 | 值 |
| --- | --- |
| `CAMPUS_ENV` | `school` |
| `CAMPUS_SCHOOL_CODE` | 学校代码；只含小写字母、数字、下划线，数据库名是 `campus_<校码>` |
| `CAMPUS_SCHOOL_DB_HOST` / `PORT` | MySQL 内网主机名和端口（默认 3306） |
| `CAMPUS_SCHOOL_DB_USER` / `PASSWORD` | 业务账号，区别于迁移、备份和管理员账号 |
| `CAMPUS_SCHOOL_DB_CA` | 容器内挂载的 CA 文件**绝对路径**，默认 `/run/secrets/school-db-ca` |
| `CAMPUS_OCR_MAX_CONCURRENCY=2` 等 | 按[配置模板](school.env.example)和容量保留；`CAMPUS_AI_ENABLED=0` 为默认关闭 |

#### 接入公司 AI 网关

尚无公司网关时，由公司运维按[私人 Coolify 部署公司网关和 DeepSeek](../contracts/company-coolify.md)建立独立公司资源。四场景试跑包在解压后的 `company/` 下构建，完整 V9 公司程序包在解压根目录构建。将该目录的 `compose.company-ai.local.yml` 用于同一 Docker 引擎上的 Docker Compose Empty 网关资源。学校应用仍按本手册的独立资源方式运行。DeepSeek Key 只保存在公司网关主机，学校常驻 API 只持有本校网关密钥及签发公钥，微信小程序仍访问原学校 API。未部署前保留 `CAMPUS_AI_ENABLED=0`，校内规则和人工审核可继续使用。

1. 按[公司网关契约](../contracts/company-ai-gateway.md)核对当前学校的当月套餐、签发公钥和专属密钥。有效且一致时复用，缺失才按授权流程新办。仅在待生效的配置副本中逐一移除旧厂商地址、型号、直连密钥等废弃变量。不要按 `CAMPUS_AI_` 前缀批量删除，不用示例覆盖现有学校配置。
2. 只在学校常驻 API 的运行时变量中设置 `CAMPUS_AI_ENABLED=1`、`CAMPUS_COMPANY_AI_URL=https://公司网关域名/gateway/v1` 和 `CAMPUS_COMPANY_AI_KEY`。替换为实际 HTTPS 地址，末尾无需追加 `/advice`。将密钥作为受保护的运行时秘密注入，请勿放入镜像构建参数、前端、初始化任务、日志或诊断截图。可用 `CAMPUS_AI_SCENES` 缩小可用场景。超时、限流等选项见[统一模型接口](../contracts/ai-gateway.md)。
3. 若已批准四项且为独立测试校，先核对历史场景开关，再一次设置 `CAMPUS_AI_SCENES=guide,contract,voucher,supplement`。它限定最大范围。已有开关可能在更新后生效，先评估影响。只获准引导时限定 `guide`。其他场景保持待测。
4. 使用现有 API 固定镜像、同等网络、挂载和拟生效配置，覆盖入口只执行 `python3 -B /app/container_api.py config --probe-db`。核对退出码 0、`DEPLOY_CONFIG_OK: mode=school task=serve` 及 `DEPLOY_PROBE_OK`。此步骤不会向网关发送请求，须另查公钥、套餐、计费权限和网关连通性。不得启动第二个业务实例。待学校批准备份、回退、费用和变更窗口后，仅使目标 API 的配置生效。若自动部署会重建其他资源，先暂停。
5. 学校超级管理员在「AI 用量与账单 → 授权与充值」预览并核对当月套餐。每月基础套餐导入后不可撤回，已有匹配授权则跳过。进入「AI 服务与模型 → 模型管理 → 场景开关」先只发布报账引导，核对相关智能体已启用。教师在小程序点引导并核对首笔新流水，获准后逐项发布合同风险、票据异常和材料补正，在合成单的财务节点用手机分别验证。每项核对新请求号、模型、Token、积分和上游账单。人工复核始终保留。
6. 轮换密钥时同步更新公司记录和学校 API 运行时秘密。临时停用可以关闭场景开关。未取得密钥或仅需本地审核时，保留 `CAMPUS_AI_ENABLED=0`。

关于数据库 TLS：

- 远程数据库必须使用受信任证书，`container_api.py` 在未显式设置测试例外时要求 `CAMPUS_SCHOOL_DB_CA`。数据库服务器证书必须覆盖 `CAMPUS_SCHOOL_DB_HOST` 中的主机名，且由该 CA 签发。
- **Coolify 中不要新设置 `CAMPUS_SCHOOL_DB_TLS` 或 `CAMPUS_ALLOW_TEST_DB_TLS`**。入口会根据 CA 自动设置 `VERIFY_IDENTITY`；`CAMPUS_ALLOW_TEST_DB_TLS=1` 仅用于隔离、一次性的合成测试，不能用于正式学校。若旧环境同时保留了 CA 和 `CAMPUS_SCHOOL_DB_TLS=REQUIRED`，入口、迁移与备份工具会按 `VERIFY_IDENTITY` 处理并输出 `DEPLOY_CONFIG_WARNING: ...`，应尽快删除旧变量；`DISABLED`、`PREFERRED` 等会关闭或弱化校验的组合仍会被拒绝。
- 使用 Coolify 自带 MySQL 时，先确认其数据库证书的主机名和签发链能被 API 的 `VERIFY_IDENTITY` 校验通过；默认自签证书不满足时，必须给数据库配置覆盖内部主机名的证书，或改用校方/云托管的合规 MySQL。不要用关闭校验来绕过。

### 挂载 CA 文件

API 镜像以 UID 10001 的 `campus` 用户运行。推荐使用 Coolify 的 **Persistent Storage → Add → Host File Mount（主机文件挂载）**：

1. 由运维在部署服务器上创建 CA 文件，例如 `/etc/campus/school-db-ca.pem`，只包含公开 CA 证书链，权限设为 root 所有、容器 UID 10001 可读（如 `0644`）；不要把私钥放进来。
2. 在 **API 应用**（只挂给 API，不挂给 Web 或 MySQL）的 Persistent Storage 中添加 Host File Mount：Host File Path 填服务器绝对路径，Destination Path 填 `/run/secrets/school-db-ca`。
3. 重新部署 API，确认 `docker exec <api-container> test -r /run/secrets/school-db-ca` 成功。若挂载到其他路径，同步修改 `CAMPUS_SCHOOL_DB_CA`。
4. CA 文件不要提交到 Git，也不要放在仓库目录内；更新证书后重新部署 API。

不要试图用 `CAMPUS_SCHOOL_DB_HOST=127.0.0.1` 绕过 CA：API 在独立容器里，127.0.0.1 指向 API 容器自身，不是数据库。

## 3. 启动前配置预检

入口程序提供不连接数据库、不启动进程、不回显密钥的纯配置检查：

```sh
python3 -B /app/container_api.py config
```

成功时退出码为 0，并输出一行 `DEPLOY_CONFIG_OK: mode=demo task=serve` 或 `DEPLOY_CONFIG_OK: mode=school task=serve`。失败时退出码为 1，逐行输出 `DEPLOY_CONFIG_ERROR: <变量名>: <原因>`；所有问题会一次汇总，但不会打印变量值或密钥。它检查变量组合、profile、遗留的 `SPRING_DATASOURCE_*` 覆盖、端口、CA 文件是否存在、权限与 TLS 模式等，**不检查数据库连通性、账号密码是否正确或证书主机名是否匹配**，这些要在启动时由真实连接验证；旧模板 CA 与 `REQUIRED` 并存时另输出 `DEPLOY_CONFIG_WARNING`。

可在 API 容器内追加真实 TLS 预检（不需要密码，也不发送业务查询或凭据）：

```sh
python3 -B /app/container_api.py config --probe-db
```

成功时在原有 `DEPLOY_CONFIG_OK` 之后增加一行 `DEPLOY_PROBE_OK: tls=VERIFY_IDENTITY host=... port=...`；预检失败时输出 `DEPLOY_PROBE_ERROR: ...` 并以 1 退出。它实际连接数据库、完成 MySQL 握手与 TLS 校验（有 CA 时校验证书链和主机名），用于区分地址/网络不可达、CA 错误、证书未覆盖主机名和旧 TLS 配置。它不验证业务账号密码、建库授权或表结构，这些仍由实际启动和 `migrate check` 检查；容器外执行时需自行提供相同 CA 与变量。

在 Coolify 部署后的 API 容器中验证当前生效环境：

```sh
docker ps --format '{{.Names}}' | grep -i api   # 在运行容器所在服务器执行
docker exec <api-container> python3 -B /app/container_api.py config
```

也可以在具有同一镜像的 Docker 主机上先用环境文件预检。正式模板把 CA 指向容器内的 `/run/secrets/school-db-ca`，预检时也要按实际宿主机 CA 路径挂载（与下节的 Host File Mount 目标一致）：

```sh
docker run --rm --env-file /secure/coolify.school.env \
  -v /etc/campus/school-db-ca.pem:/run/secrets/school-db-ca:ro <API_IMAGE> config
docker run --rm --env-file /secure/coolify.demo.env <API_IMAGE> config
```

建校任务使用独立的 `/secure/init.env`（只含 `school` 常驻 API 变量、管理员初始化信息及可选 `CAMPUS_SCHOOL_HALLS`，不含迁移/备份/数据库管理员/`CAMPUS_MYSQL_*` 等只给一次性 job 的变量），用同一入口加参数检查：

```sh
docker run --rm --env-file /secure/init.env \
  -v /etc/campus/school-db-ca.pem:/run/secrets/school-db-ca:ro <API_IMAGE> config --initialize-school
```

若修改了 `CAMPUS_SCHOOL_DB_CA` 的容器内路径或 CA 的宿主机路径，同步调整 `-v` 两侧和模板中的值。

只有 `school` 模式允许 `--initialize-school`。初始化任务拒绝空白初始密码、公司网关地址与密钥，也不能启用模型。旧模板中的 `CAMPUS_AI_LEGACY_DEFAULT=0` 会被忽略。

> 预检通过不代表容器健康。数据库迁移、初始化、证书校验和 Web 代理链路要按下一节和验收清单实测。

## 4. 构建参数、版本标识与发布核对

Coolify 的 Dockerfile 构建不会自动注入当前 Git 提交。发布时在 **API 与 Web 两个应用**的构建参数（Build Arguments，或当前 Coolify 版本中勾选为构建期可用的变量）里设置同一个 `CAMPUS_BUILD_REVISION`，值为完整提交 SHA 或不可变发布标签。它是构建参数，不是运行期补丁；只需让 Dockerfile 在构建阶段读到它，不要在容器启动后替换 `/version.json` 或 JAR 内容。

- API 的 `BuildInfo` 从 JAR 读取应用版本，并读取镜像中设置的 `CAMPUS_BUILD_REVISION` 环境变量，由 `/api/v1/status` 返回 `version` 和 `revision`。不要在运行时覆盖该标识。
- Web 镜像构建时生成 `/version.json`（内容含 `version` 与可选 `revision`），Nginx 返回 `no-cache`，Service Worker 不拦截该文件。
- 两个镜像的 `version` 来自同一应用版本；发布核对还要求两边的 `revision` **非空且完全相等**。为空时本地开发可正常构建，但正式发布核对会失败。
- `CAMPUS_BUILD_REVISION` 格式错误会直接使镜像构建失败；运行入口也会拒绝格式非法的值。Compose 构建和手工 `docker build` 使用同一参数名。
- Coolify 的 GitHub webhook 自动部署只按当前提交重建，**不会自动更新构建参数**。正式学校应关闭 `main` 无审批自动部署，每次发布先将 API 与 Web 的 `CAMPUS_BUILD_REVISION` 同时更新为同一次发布的完整提交 SHA 或新的不可变发布标签，再手动触发重建；若保留自动部署，也必须把两处构建参数的更新纳入每次发版流程，不能沿用上一次的旧值。

部署 API 与 Web 后，在可访问正式域名的运维机（Node.js 22+）执行：

```sh
node scripts/version-check.mjs \
  --api https://office.school.example \
  --web https://office.school.example
```

成功时输出 `{"ok":true,"version":"1.0.0-rc.4.2","revision":"<同一提交或标签>","api":"https://office.school.example/api/v1/status","web":"https://office.school.example/version.json"}`。脚本分别读取 `<API>/api/v1/status` 与 `<Web>/version.json`，要求两者为 JSON、版本一致且构建标识非空一致；不允许 HTML 回退页、重定向、凭据或非本机 HTTP。失败时先看两个应用的构建日志，确认本次 API 与 Web 都由同一提交、同一 `CAMPUS_BUILD_REVISION` 重新构建并部署。

使用 Compose 时，在环境文件中填写该变量，或在执行构建的 shell 中导出 `CAMPUS_BUILD_REVISION="$(git rev-parse HEAD)"`（shell 变量优先于 `--env-file`），再执行 `docker compose ... build api web migrate backup`。`migrate`、`backup` 镜像不带版本端点，但仍使用同一发布标签和同一提交构建。手工构建镜像也可显式传入 `--build-arg CAMPUS_BUILD_REVISION=<提交或标签>`。

### 常规升级保留 OCR 缓存

RC4.2 学校 API 已含 PaddlePaddle、OCR 模型和中文字体。日常修改审批、财务和 UI 时，沿用受信构建器，检查实际构建命令未强制加 `--no-cache`。查看 pip、模型准备、字体安装步骤有无 `CACHED`。换机或缓存失效时仍可能重新下载。先保留旧镜像，尽可能在切换前完成新镜像检查。切换后除两端一致外，还要把 `version` 和 `revision` 与指定发布目标逐项比对。

构建参数只传本次需要的非秘密标识。核对学校网关 Key、数据库及其他业务凭据仅供运行时使用。公司跨校交付可使用按校签发的离线成品。专用 OCR 基础镜像仍在规划中，无需新增 Coolify 资源或填写自定义镜像变量。参见完整源码中的[OCR 下载排障和离线检查](../contracts/linux-ocr-image.md)。

## 5. Web 应用

- 用与 API 相同的仓库提交创建 Web 应用：Dockerfile `deploy/Dockerfile.web`。Web 运行期不需要 `CAMPUS_*` 环境变量。
- 为 Web 配置 HTTPS 域名并指向容器端口 **80**；不要给 API 或 MySQL 配置公共域名/端口。
- Web 镜像内的 Nginx `/api/` 反向代理固定到 `smartoa-api:8080`。确认 API 别名和网络设置正确，否则页面能打开但 API 会返回 502。
- 镜像自带 `/healthz` 健康检查；API 镜像自带 `container_api.py health` 健康检查（检查内部风控 `/health` 和数据库驱动的 `/api/v1/status`）。不要用 `curl` 或 `wget` 自定义 API 健康检查，镜像里可能没有这些工具。
- PWA 安装和 Service Worker 需要 HTTPS，正式环境通过 Coolify 代理证书即可满足；API 不缓存业务数据，详见 [Web README](../apps/web/README.md)。

## 6. 首次建校、迁移与备份任务

**常驻 API 环境变量模板不包含任何一次性凭据。** 首次建校、授权、迁移、初始化和备份使用与本次发布同一提交构建的对应角色镜像，在临时容器中执行；不要把 `CAMPUS_SCHOOL_MIGRATION_*`、`CAMPUS_SCHOOL_BACKUP_*`、`CAMPUS_SCHOOL_DB_ADMIN_*`、`CAMPUS_SCHOOL_INITIAL_PASSWORD`、`CAMPUS_SCHOOL_NAME/ADMIN/ADMIN_NAME/HALLS` 写进 Coolify 常驻 API 应用。

在 Linux Docker 主机（例如 Coolify 部署服务器）上，先检出与本发布同提交的仓库并在仓库根目录执行预检；也可继续使用 Compose 一次性任务（需要 `docker compose`，命令与镜像标签已在契约中固定）：

```sh
python3 -B scripts/container-check.py          # 静态/配置检查（不需要 Docker）
python3 -B scripts/container-check.py --live   # 有 Docker + OpenSSL 的 Linux 环境：完整镜像与数据库演练
```

正式学校的首次交付顺序与 Compose 命令见[容器交付契约「首次交付」](../contracts/container-deployment.md#首次交付)，旧校升级见[「旧校升级和回退」](../contracts/container-deployment.md#旧校升级和回退)。

如果使用 Compose 一次性服务，各服务只接收自己那段 `environment:`，可以继续用一份 `/secure/opening.env`。直接 `docker run --env-file` 或 `scripts/school-ops.mjs` 会把文件整份注入容器，因此**必须按任务拆分环境文件**（放在仓库外、仅运维可读；除特别说明外，每个文件都要有 `CAMPUS_ENV=school` 和 `CAMPUS_SCHOOL_CODE`，以及该任务用到的数据库主机、端口、CA 等基础项）：

| 文件示例 | 用途 | 内容要点 |
| --- | --- | --- |
| `/secure/init.env` | `init`（API 镜像的 `--initialize-school`） | 数据库主机、端口、用户、密码、CA，加 `CAMPUS_SCHOOL_NAME`、`CAMPUS_SCHOOL_ADMIN`、`CAMPUS_SCHOOL_ADMIN_NAME`、`CAMPUS_SCHOOL_INITIAL_PASSWORD`、可选 `CAMPUS_SCHOOL_HALLS`。请勿包含迁移、备份、数据库管理员、`CAMPUS_MYSQL_*` 变量、管理员 TOTP 或公司网关配置 |
| `/secure/grants.env` | `grants prepare\|activate\|regrant\|audit\|harden` | 数据库连接/CA、`CAMPUS_SCHOOL_DB_USER/PASSWORD`、`CAMPUS_SCHOOL_MIGRATION_USER/PASSWORD`、`CAMPUS_SCHOOL_BACKUP_USER/PASSWORD`、`CAMPUS_SCHOOL_DB_ADMIN_USER/PASSWORD`、可选 `CAMPUS_SCHOOL_DB_ACCOUNT_HOST`（默认 `127.0.0.1`）；不包含建校初始化字段 |
| `/secure/migrate.env` | `migrate plan\|apply\|check` | 数据库连接/CA、`CAMPUS_SCHOOL_MIGRATION_USER/PASSWORD`；可保留 `DB_USER`/`BACKUP_USER` 名称供账号分离核对，不带备份密钥或管理员密码 |
| `/secure/backup.env` | `backup` | 数据库连接/CA、`CAMPUS_SCHOOL_BACKUP_USER/PASSWORD`、`CAMPUS_SCHOOL_BACKUP_KEY`（32 字节标准 base64），可选 `CAMPUS_BACKUP_HOUR`、`CAMPUS_BACKUP_RETENTION_DAYS` |
| `/secure/restore.env` | `restore <备份编号>` | 只需 `CAMPUS_ENV=school`、`CAMPUS_SCHOOL_CODE`、`CAMPUS_SCHOOL_BACKUP_KEY`、可选 `CAMPUS_SCHOOL_RESTORE_ADMIN_PASSWORD`；`restore` 固定 `--network none`，环境文件含任何数据库连接、迁移、备份账号或数据库管理员凭据都会被拒绝 |

`CAMPUS_SCHOOL_HALLS` 只影响初始化且必须写成 env 文件中**单引号包住的一行 JSON 数组**，数组内用双引号，不能有尾逗号，例如 `CAMPUS_SCHOOL_HALLS='["南区食堂","北区食堂"]'`。它只能放在独立 `init.env` 中，不要传入常驻服务或其它任务，也不要拆成多行。

三个一次性任务角色由不同 Dockerfile 构建，`--image` 不能随便互换：

- `grants` / `migrate`：`deploy/Dockerfile.migrate` 构建的 `<project>-migrate:<tag>`（MySQL 8.4 客户端 + Node；默认入口是迁移脚本）。
- `init`：`deploy/Dockerfile.api` 构建的 `<project>-api:<tag>`（API 镜像入口 `container_api.py`）。
- `backup` / `restore`：`deploy/Dockerfile.backup` 构建的 `<project>-backup:<tag>`（默认入口是备份/恢复脚本）。

`scripts/school-ops.mjs` 强制显式传入镜像、环境文件、网络（`restore` 固定断网）、校码确认和需要的 CA 挂载，打印不含密钥摘要后调用本机 `docker run`。示例（把引号里的内容换成实际镜像引用、学校专用网络、校码和宿主机 CA 路径）：

```sh
MIGRATE_IMAGE='registry.example/school-migrate:1.0.0-rc.4.2'
API_IMAGE='registry.example/school-api:1.0.0-rc.4.2'
BACKUP_IMAGE='registry.example/school-backup:1.0.0-rc.4.2'
NET='school-example-net'
CA='/etc/campus/school-db-ca.pem'
CODE='schoolcode'

node scripts/school-ops.mjs grants prepare --image "$MIGRATE_IMAGE" --env-file /secure/grants.env --network "$NET" --ca-file "$CA" --confirm "$CODE"
node scripts/school-ops.mjs migrate plan --image "$MIGRATE_IMAGE" --env-file /secure/migrate.env --network "$NET" --ca-file "$CA" --confirm "$CODE"
node scripts/school-ops.mjs migrate apply --image "$MIGRATE_IMAGE" --env-file /secure/migrate.env --network "$NET" --ca-file "$CA" --confirm "$CODE"
node scripts/school-ops.mjs migrate check --image "$MIGRATE_IMAGE" --env-file /secure/migrate.env --network "$NET" --ca-file "$CA" --confirm "$CODE"
node scripts/school-ops.mjs grants activate --image "$MIGRATE_IMAGE" --env-file /secure/grants.env --network "$NET" --ca-file "$CA" --confirm "$CODE"
node scripts/school-ops.mjs init --image "$API_IMAGE" --env-file /secure/init.env --network "$NET" --ca-file "$CA" --confirm "$CODE"
```

旧校升级时在 `migrate plan` 或 `migrate apply` 增加已核实的 `--baseline=<032..050>`。只在环境文件带 `CAMPUS_SCHOOL_DB_CA` 时需 `--ca-file`，正式学校必须带 CA。可按以下步骤备份与恢复。

存量学校完成本次迁移后，如应用账号缺少新增表的写权限，直接运行 `node scripts/school-grants.mjs regrant --confirm=campus_<校码>`；用包装器时为 `node scripts/school-ops.mjs grants regrant --image "$MIGRATE_IMAGE" --env-file /secure/grants.env --network "$NET" --ca-file "$CA" --confirm "$CODE"`（包装器自动追加库确认），Compose 则为 `grants regrant --confirm=campus_<校码>`。它先核对迁移已完成，只补充缺失的受控表级写权限，不执行迁移、不创建账号、不修改密码、不撤销已有超额权限；授予前会在任务日志逐条打印 `School grants diff: + <GRANT 语句>`，便于核对本次差异。应用账号若缺库级 `SELECT, SHOW VIEW` 读授权会拒绝并需 DBA 人工处理；其他异常授权形态也须由 DBA 核定。需要收窄权限时继续使用 `harden`。命令可重复执行，已存在权限不会再次授予。

```sh
node scripts/school-ops.mjs backup --image "$BACKUP_IMAGE" --env-file /secure/backup.env --network "$NET" --backup-volume school-example-backups --ca-file "$CA" --confirm "$CODE"
node scripts/school-ops.mjs restore 20261230T010203Z-0123456789abcdef0123456789abcdef \
  --image "$BACKUP_IMAGE" --env-file /secure/restore.env \
  --backup-volume school-example-backups --recovery-volume school-example-restore --confirm "$CODE"
```

工具只负责安全地启动任务容器并汇报结果；`grants`、`migrate`、`init` 完成后仍要按验收清单验证健康与业务。要点：

1. DBA（或 Coolify 数据库管理员）先创建**空库** `campus_<校码>`（utf8mb4 / utf8mb4_0900_ai_ci）和专用内网网络；准备地址覆盖 API、迁移、备份任务的账号来源限制 `CAMPUS_SCHOOL_DB_ACCOUNT_HOST`。
2. 按 [配置模板](school.env.example) 准备上述受控临时文件与只读 CA 挂载（Compose 可用一份合并的 `/secure/opening.env`）；不要把文件提交到 Git，也不要贴进聊天或日志。
3. 同一发布标签依次执行：`grants prepare` → `migrate plan` → `migrate apply` → `migrate check` → `grants activate` → `init`。`migrate` 默认入口是 `/usr/local/bin/node /app/scripts/school-migrate.mjs`；`grants` 由包装器或 Compose 用 `/usr/local/bin/node /app/scripts/school-grants.mjs` 覆盖入口。
4. 初始化完成后，从 Coolify API 环境变量中移除全部一次性变量（它们本就不应存在），只保留 [`coolify.school.env.example`](coolify.school.env.example) 的常驻变量，重新部署 API/Web 并验收。
5. 日常迁移必须停写、先确认可恢复备份，再执行 `plan/apply/check`；备份/恢复任务使用 `deploy/Dockerfile.backup` 同一发布标签，详见[自动备份与恢复演练](../contracts/container-deployment.md#自动备份与恢复演练)。

如果无法在部署服务器执行临时容器，或需要 Coolify 自动编排建校/迁移/备份，应改用[Compose 交付路线](../contracts/container-deployment.md)或在 Coolify 中把 jobs 建成独立的一次性资源（使用各自的 job 环境变量，绝不能复用常驻 API 的环境变量）。**不要在 Coolify 已运行的 API 容器里用 `docker exec` 注入一次性凭据执行建校或迁移。**

## 7. 发布检查清单

- [ ] Coolify API 应用的环境变量来自正确模板（demo 与 school 不混用），`CAMPUS_ENV` 与所选数据库匹配。
- [ ] API 容器的 `container_api.py config` 返回 `DEPLOY_CONFIG_OK`，且部署日志无 `DEPLOY_CONFIG_ERROR`；网络或 CA 有变更时追加 `--probe-db` 确认 `DEPLOY_PROBE_OK`。
- [ ] API、Web、MySQL 在同一个学校专用网络；API 有 `smartoa-api` 别名；未给 API/MySQL 分配公共域名或公开端口。
- [ ] API 与 Web 的发布构建参数都设置了同一个非空 `CAMPUS_BUILD_REVISION`；部署后 `node scripts/version-check.mjs --api <地址> --web <地址>` 返回 `ok:true`，两边版本与构建标识一致。
- [ ] 一次性任务使用对应角色镜像（`migrate`/`api`/`backup`），非 demo 任务用 `--confirm` 确认校码；直接注入容器的 `--env-file` 按任务拆分，`init.env` 不含迁移/备份/管理员凭据，`restore.env` 不含数据库凭据。
- [ ] 正式学校已挂载 CA 文件；数据库证书覆盖 `CAMPUS_SCHOOL_DB_HOST`；没有设置 `CAMPUS_ALLOW_TEST_DB_TLS=1`；新配置不手工设置 `CAMPUS_SCHOOL_DB_TLS`，旧模板残留的 `REQUIRED` 已消除。
- [ ] 建校/迁移任务执行成功后才启动常驻 API；API 与 Web 使用同一发布提交或镜像标签，学校库版本匹配。
- [ ] 存量学校迁移后如新增业务表，已补授应用账号缺失的表级写权限（`grants regrant` 或显式 `GRANT`），并保留审计/追加-only 表的只追加约束。
- [ ] 通过 Web 域名验证登录、`/api/v1/status` 和业务页面；确认 HTTPS 证书有效、PWA 可安装、`/api/` 返回 JSON 而非 502。
- [ ] 启用 AI 时，核对学校代码、当月套餐、专属密钥、场景权限和积分余额。按请求号核对公司网关与学校账单的 Token 用量和扣分。
- [ ] 正式学校关闭 `main` 无审批自动部署；仅用经确认的发布标签，先备份/验真再升级。
- [ ] API 中不包含任何 job-only 凭据；管理员 TOTP 密钥仅在启用后通过受保护方式注入常驻 API。

## 8. 常见故障

| 现象 | 排查 |
| --- | --- |
| API 启动日志 `DEPLOY_CONFIG_ERROR: CAMPUS_ENV: set the deployment mode to demo or school` | 该资源是 Dockerfile 应用，未读取 Compose 的默认值；在 Coolify Environment Variables 填入对应模板，重新部署，并用 `docker exec ... container_api.py config` 复核 |
| `DEPLOY_CONFIG_ERROR: CAMPUS_SCHOOL_DB_CA` | CA 路径不是容器内绝对路径、未挂载 Host File Mount、文件不可读，或远程数据库主机却没配 CA；检查挂载目标 `/run/secrets/school-db-ca` 与 UID 10001 读取权限 |
| `DEPLOY_CONFIG_WARNING` 提示旧 TLS 变量 | 旧模板同时带了 CA 与 `CAMPUS_SCHOOL_DB_TLS=REQUIRED`；当前已自动按 `VERIFY_IDENTITY` 运行，删除旧变量后重新部署即可消除提示。若输出 `DEPLOY_CONFIG_ERROR`，请按错误改为由 CA 自动选择或删除冲突变量 |
| `DEPLOY_PROBE_ERROR` 连接超时或主机不可达 | 在 API 容器内执行 `config --probe-db`；核对数据库服务名、端口、同一学校专用网络和数据库容器健康。预检超时可通过真实启动日志与网络策略继续排查 |
| `DEPLOY_PROBE_ERROR` 证书校验失败 | 核对 CA 是否为签发该数据库证书的 CA、证书是否过期，以及 `CAMPUS_SCHOOL_DB_HOST` 是否出现在证书 SAN 中；不要关闭主机名校验绕过 |
| API 启动提示 `School migration ... pending` 或 `Apply all schema scripts ...` | 数据库结构落后于当前镜像。先备份并停写，用同发布标签的迁移镜像执行 `migrate plan`、`apply`、`check`；若旧模板基准确认困难，显式带已核实的 `--baseline`。不要只给表授权或反复重启 API |
| API 启动日志提示 `TLS certificate verification failed` / `PKIX path building failed` / 主机名不匹配 | 属于数据库 TLS 校验失败，不是账号问题。核对 CA 挂载、证书链、有效期与证书 SAN 是否覆盖当前数据库主机名，使用 `config --probe-db` 复核 |
| `DEPLOY_CONFIG_ERROR: SPRING_DATASOURCE_*` 或 `SPRING_PROFILES_ACTIVE` | 删掉旧 Spring 覆盖变量；容器入口会从 `CAMPUS_ENV` 自动设置 profile 和监听地址 |
| 版本核对提示“缺少构建标识”“构建标识不一致”或 `/version.json` 返回 HTML | 在 API 和 Web 应用的构建参数中设置同一个非空 `CAMPUS_BUILD_REVISION` 并重新构建两个镜像；确认 Web 的 `/version.json` 未被 SPA 回退成 `index.html`，不要靠运行期替换文件绕过 |
| 版本核对提示“版本不一致”或 API 未返回有效 version | API 与 Web 不是同一次发布：用同一提交和发布标签构建并部署两个镜像，API 日志或 `/api/v1/status` 应返回语义化版本（如 `1.0.0-rc.4.2`） |
| 建校后没有食堂或启动时报 `CAMPUS_SCHOOL_HALLS` 格式错误 | `CAMPUS_SCHOOL_HALLS` 只在独立 `init.env` 中写一行单引号 JSON 数组、双引号名称、无尾逗号；不传则初始为零个食堂，随后在学校后台创建 |
| `school-ops.mjs` 提示 `--image`、网络、校码确认或环境文件被拒绝 | 检查镜像角色、完整不可变 tag/digest、`CAMPUS_ENV=school`、`--confirm` 与 `CAMPUS_SCHOOL_CODE` 一致、对应任务环境文件是否含禁止字段；`restore` 不要传 `--network` |
| 配置了公司网关但仍走本地规则 | 检查 `CAMPUS_AI_ENABLED=1`、网关 HTTPS 证书链、学校专属密钥、当月套餐与余额、`CAMPUS_AI_SCENES` 和 Web 场景开关。在调用日志中取得请求号供公司核对，请勿传递密钥。 |
| API 容器反复重启/unhealthy | 先看启动日志是否有数据库 TLS/主机名校验、库未迁移或学校未初始化；`health` 失败也说明 `/api/v1/status` 或内部风控未就绪，不要只加大重启次数 |
| 页面能打开，`/api/` 返回 502 | API 未运行，或 Web 与 API 不在同一网络、API 未设置 `smartoa-api` 网络别名；检查 Web 容器内能否解析并连接 `smartoa-api:8080` |
| 安装 PWA 无提示 | 确认访问的是 HTTPS 正式域名（本地 localhost 例外），并检查 `/manifest.webmanifest`、`/sw.js` 和 `/icons/` 返回 200 |
| 学校换库或调岗后余额为 0、旧流水仍在 | 属[智能体中心与用量](../contracts/agents.md)的既定计费规则：可用余额按 0 展示，已有流水与原部门保留；不是部署错误 |

### 构建阶段出现 ReadTimeoutError

若首个错误位于 `pip install --require-hashes`，下载 `paddlepaddle` 时在 `files.pythonhosted.org` 超时，先核实原服务状态和构建节点的文件下载链路。不要把后续清理临时容器时的 `No such container` 当作首因。原服务正常且未切换时，保留原库、原卷和旧镜像。下载恢复后使用正常缓存重试，保留依赖哈希和 TLS 校验。运行时填 `PIP_TIMEOUT` 或改 AI 网关配置无法修复构建阶段的超时。

### 票据与合同的中文预览检查

部分 PDF 只声明宋体等字体，文件本身没有嵌入字形。原文识别可能读到中文，预览图却只剩数字。学校 API 镜像安装 `fonts-wqy-zenhei`，构建时会让运行账号通过正式 PDFium 渲染路径检查一张纯中文测试页。校验失败时请检查镜像字体及读取权限，保留上一版服务。

升级时重建学校 API 和 Web 镜像。上线后用一张新的合成 PDF 核对中文抬头、商品明细、合同主体、原文定位和归档预览。已有档案的完整性校验只确认文件与封存时一致。历史底图若已缺字，请核对冻结原件并保留原始证据，不要覆盖底图或改写摘要。

如果前置代理注入了浏览统计或内联脚本，开发者控制台可能提示 CSP 拦截。请核对域名的代理设置，优先停用 OA 域名不需要的脚本注入，保持应用的安全策略。

## 9. 官方参考与验证边界

Coolify 官方文档（页面名称以所用版本为准）：

- [Docker Compose 资源与环境变量](https://coolify.io/docs/applications/builds/docker-compose)
- [Destinations / Docker 网络隔离](https://coolify.io/docs/core/networking/destinations/manage)
- [File mounts（主机文件挂载）](https://coolify.io/docs/core/persistent-storage/storage-mounts/file-mounts)
- [Coolify 网络与代理](https://coolify.io/docs/core/networking-in-coolify)

本仓库的自动化可以在没有 Docker/Coolify 的机器上验证环境变量模板、构建参数/版本核对脚本、一次性任务包装器、`container_api.py config`、配置拒绝信息和 Java/前端回归；**真实 Coolify 中的域名、代理、构建参数传递、数据库证书主机名、MySQL 版本和容器健康状态仍需在目标服务器按第 7 节验收**。有 Linux Docker 和 OpenSSL 时，先执行 `python3 -B scripts/container-check.py --live` 验证镜像与数据库交付链路。
