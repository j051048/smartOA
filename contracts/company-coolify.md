# 在私人 Coolify 上联调学校 OA、公司 AI 网关和 DeepSeek

适用于一台自己控制的 Linux 测试机、一个独立测试学校和一个已获准使用的模型账号。公司交付包 V9 使用运营库 V7。当前源码学校基线为 `1.0.0-rc.4.2`、迁移 `050`，先核实现场的 API、Web 和小程序是否支持本次联调。教师和财务用微信真机依次测报账引导、合同风险、票据异常和材料补正。每项新调用都可能产生费用。学校前端和小程序仍然只访问原学校 API。

**首次搭建四场景试跑环境**时，给部署机器人发送 `output/公司网关Coolify/知行校园-Coolify-SSH-四场景真机试跑包.zip` 和独立核实的文件摘要。已有可用后台和网关时，直接核对第 4 节的授权及配置。试跑通过 SSH 本地转发登录公司后台。员工以后需要从手机浏览器登录时，按源码根目录的[正式生产环境部署说明指南](../正式生产环境部署说明指南.md)安排私网接入。

**已有学校升级**请另按完整源码中的 [RC4.1 升级与回退](rc4.2-delivery.md)操作。下表两份存量 ZIP 都不含学校应用镜像，内置版本检查只识别单段候选号。核对 `1.0.0-rc.4.2` 时使用目标提交的 `scripts/version-check.mjs`。需要出包、回执或运维心跳时，先按[公司部署手册](company-deployment.md)核对工具兼容性。

| 交付物 | 入口 | Docker 构建目录 |
| --- | --- | --- |
| 四场景试跑包 | 根目录 `01-部署机器人完整提示词.txt`、`ops/INSTALL.md` 和 `02-真机验收单.md`，`config/` 只有配置示例 | 解压后的 `company/` |
| 完整 V9 公司程序包 `知行校园-公司运营中心V9-Coolify.zip` | 本文的手动安装步骤，适用于没有 `ops/` 的独立程序包 | 解压根目录 |

先只读记录原学校域名、证书、资源名、镜像和卷标识、健康状态、近期错误、原场景开关和已验真的备份。检查是否有真实用户。未获批准不得重启、重建或切换学校服务，不能为了接入网关初始化或迁移学校库。校方版本不兼容、只能整栈重建、备份或回退条件未确认时，保持原状。涉及写入的验收只用独立测试学校及合成材料。

| 位置 | 持有的内容 | 访问方式 |
| --- | --- | --- |
| 公司运营中心 | 签发私钥、独立口令、MFA 保护密钥、公司库 | 本机 17809 经 SSH 隧道，仅限员工 |
| 公司网关 | 签发公钥、DeepSeek Key、同一份本地公司库 | 单独 HTTPS 域名，由 Coolify 代理至容器 8080 |
| 学校常驻 API | 公司签发公钥、该校独立 `sk_oa_…`、本校当月授权 | 仅向公司 `/gateway/v1/advice` 发请求 |
| 学校 Web 与微信小程序 | 学校登录态 | 不配置上述任何密钥 |

**已有公司运营中心 V7 库就跳过第 1 步。** 沿用其实际目录、签发身份和运行 UID/GID。网关与运营中心须在同一台主机、同一份本地 SQLite 库上各运行一个实例。不要复制活动库、挂网络共享盘或把同一授权主体部署成多套活动库。学校 MySQL 和附件目录不挂入公司服务。若现有公司库在另一台机器，应在那里部署网关。个人服务器上的试验数据与正式公司数据分开。

## 1. 首次在空环境启用公司运营中心

### 四场景试跑包

独立核对 ZIP 摘要并检查包内路径，解压到全新的受控目录。在解压根目录执行 `sha256sum -c SHA256SUMS.txt`。核实同机 Docker、Compose、已验真的 `node:24-slim`、独立目录及 17809 回环端口。按包内 `ops/INSTALL.md` 分段执行，使用 `ops/office.compose.yml` 启动一个后台，跳过下方手动安装。不要把整个试跑包根目录挂作程序目录。程序根下应直接可见 `scripts/company-server.mjs` 和 `apps/web/company/dist/index.html`。

试跑专用后台省略 `--origin`，健康检查通过本机回环地址直连。已启用私网 HTTPS 的管理站沿用原来的 `--origin` 和身份验证设置，不作降级。不要给后台开通 Coolify 公网路由。首次登录和 SSH 步骤见本节末。

新装时按试跑包 `config/staff.json.example` 核对管理员、运营与独立复核员。未测试收款时可按安装说明移除 `finance` 示例对象。只给本人授权学校。不得为通过初始化或签发而虚构人员。

### 完整 V9 程序包手动安装

在公司宿主机的受控 Bash 终端执行。使用 Docker、OpenSSL 和已校验的 Node 24 slim 镜像。把与网关兼容的公司运营中心 V9 ZIP 解压到 `/opt/smartoa-company/current`，此目录下需直接包含 `scripts/company-server.mjs` 和 `apps/web/company/dist/index.html`。也可从同一版可信源码在 `apps/web` 执行 `npm ci && npm run build:company`，用 `scripts/company-pack.ps1 -OutputFile <新文件.zip>` 生成包。勿使用临时演示进程。

以下路径和专用 UID/GID 10042 仅用于首次全新安装。先确认无冲突，宿主机采用不映射用户的标准 Docker，源程序可被该 UID 读取。已有签发主体或安装目录需按[升级和恢复手册](company-deployment.md)办理。授权私钥与用于安装包签名的发行私钥分开保管。

```bash
set -eu
umask 077
for dir in /srv/smartoa-company /etc/smartoa-signing /etc/smartoa-secrets /etc/smartoa-gateway /run/smartoa-handover; do
  test ! -e "$dir" && test ! -L "$dir" || { echo "已有路径，请先核对 $dir"; exit 1; }
done
install -d -o 10042 -g 10042 -m 700 /srv/smartoa-company /etc/smartoa-signing \
  /etc/smartoa-secrets /etc/smartoa-gateway /run/smartoa-handover
openssl rand -base64 32 > /etc/smartoa-secrets/sign-pass
chown 10042:10042 /etc/smartoa-secrets/sign-pass
```

用受控编辑器在 `/run/smartoa-handover/roles.json` 填好实名员工。以下三条为格式示意，全部替换为实际人员和各自独立的 16 至 128 字符随机临时密码。测试账号也要分开操作。正式环境由不同人员办理签发和复核。不要将原件、密码或激活码发给部署机器人。

```json
[
  {"username":"lab.admin","name":"林老师","role":"admin","password":"请替换管理员密码","allSchools":true,"schoolCodes":[]},
  {"username":"lab.ops","name":"陈老师","role":"ops","password":"请替换运营密码","allSchools":false,"schoolCodes":[]},
  {"username":"lab.reviewer","name":"许老师","role":"reviewer","password":"请替换复核密码","allSchools":false,"schoolCodes":[]}
]
```

同一终端继续执行，替换下面的三个人员登录名。仅在首次初始化时生成新密钥，后续重启复用原文件。`data` 子目录由初始化命令创建。

```bash
chmod 600 /run/smartoa-handover/roles.json
chown 10042:10042 /run/smartoa-handover/roles.json
base=(--read-only --cap-drop=ALL --security-opt=no-new-privileges -u 10042:10042 -w /app
  -v /opt/smartoa-company/current:/app:ro -v /srv/smartoa-company:/srv/smartoa-company)
identity=(--key /etc/smartoa-signing/issuer.pem --pass-file /etc/smartoa-secrets/sign-pass)
db=(--data /srv/smartoa-company/data "${identity[@]}")
officeInit(){
  docker run --pull=never --rm --network none "${base[@]}" \
    -v /etc/smartoa-signing:/etc/smartoa-signing \
    -v /etc/smartoa-secrets:/etc/smartoa-secrets \
    -v /run/smartoa-handover:/handover node:24-slim node "$@"
}
officeInit scripts/school-license.mjs keygen "${identity[@]}" --public /etc/smartoa-signing/issuer.pub
officeInit scripts/company-server.mjs mfa-key --out /etc/smartoa-secrets/mfa-key
officeInit scripts/company-server.mjs init "${db[@]}" --passwords /handover/roles.json
for name in lab.admin lab.ops lab.reviewer; do
  officeInit scripts/company-server.mjs enroll "${db[@]}" --user "$name" --out "/handover/$name.txt"
done
install -o 10042 -g 10042 -m 600 /etc/smartoa-signing/issuer.pub /etc/smartoa-gateway/issuer.pub
docker run -d --pull=never --name smartoa-office --restart unless-stopped --network host \
  --read-only --cap-drop=ALL --security-opt=no-new-privileges -u 10042:10042 -w /app \
  -v /opt/smartoa-company/current:/app:ro -v /srv/smartoa-company/data:/srv/smartoa-company/data \
  -v /etc/smartoa-signing/issuer.pem:/etc/smartoa-signing/issuer.pem:ro \
  -v /etc/smartoa-secrets/sign-pass:/etc/smartoa-secrets/sign-pass:ro \
  -v /etc/smartoa-secrets/mfa-key:/etc/smartoa-secrets/mfa-key:ro \
  node:24-slim node scripts/company-server.mjs serve "${db[@]}" \
  --mfa-key /etc/smartoa-secrets/mfa-key --port 17809
```

### 电脑登录与首次验证

1. 检查后台只监听 Linux 主机的 `127.0.0.1:17809`。主机上直连 `http://127.0.0.1:17809/ops/health`，应返回 `status=ok`、`mode=company`、`schema=7`。不向公网开放此端口。
2. 在已有转发权限的电脑确认 SSH 主机指纹，执行 `ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:17809:127.0.0.1:17809 用户@服务器`。保持窗口打开，浏览器访问 `http://127.0.0.1:17809/`。应用核对完整 Host，不能只换本地端口或改用 localhost。无法转发时先停下，不放宽后台的来源校验。
3. 各员工用独立密码和对应的激活文件登录，24 小时内绑定验证器、输入六位动态码并修改初始密码。密码和激活文件经不同渠道交付，随后安全清理临时文件，妥善分离备份签发私钥、口令和 MFA 密钥。退出后按 Ctrl+C 断开隧道。后台与网关仍会继续运行。正式管理站使用[内网 HTTPS 与 MFA](company-mfa.md)。

## 2. 在网关主机填写供应商密钥

在 [DeepSeek 开放平台](https://platform.deepseek.com/api_keys)创建单独的测试 Key，确认账户余额并限制试用支出。仅在服务器受限文件 `/etc/smartoa-gateway/gateway.json` 中替换下列占位值。使用本地受控编辑器，避免命令行、终端历史、聊天、项目文件、构建参数或共享环境变量留存真实值。

```json
{
  "timeoutMs": 30000,
  "routes": {
    "deepseek": {
      "baseUrl": "https://api.deepseek.com",
      "model": "deepseek-flash",
      "key": "仅在服务器填入真实DeepSeek密钥"
    }
  }
}
```

```bash
chmod 600 /etc/smartoa-gateway/gateway.json
chown 10042:10042 /etc/smartoa-gateway/gateway.json
```

网关目录只保留 `issuer.pub` 和 `gateway.json`，目录 0700、文件 0600，属主与公司库一致。不得含链接。公司网关自动追加 `/chat/completions`。参考 [DeepSeek 接入与当前模型](https://api-docs.deepseek.com/) 和 [思考模式](https://api-docs.deepseek.com/guides/thinking_mode/)，本实现对官方地址关闭默认思考，给限定的 JSON 建议保留 512 个输出 Token。部署时再核对[供应商计价](https://api-docs.deepseek.com/quick_start/pricing/)及数据处理约定。更换上游 Key 后重启网关；地址或型号改变还需重新确认定价。

## 3. 给 Coolify 单独创建一个公司网关资源

将 `ai.example.com` 替换成自己的 HTTPS 子域名，DNS 指向测试机，确认 443、证书和防火墙。网关对外限制为学校 API 的出站地址和授权验收来源。只向供应商发出必要的 HTTPS 请求。避免代理记录鉴权头与正文。下面两种方式选一种，勿修改学校现有资源的构建文件。

### 方式 A · 从已验真的试跑包或完整公司程序包构建

必须在 Coolify **目标服务器**本地 Docker 引擎构建。试跑包在解压根目录验证文件清单后执行 `cd company`。若使用独立的 `知行校园-公司运营中心V9-Coolify.zip`，先用其配套的外部校验清单核对程序 ZIP，校验通过再解压到全新的受控目录，直接在该解压根目录构建。不要混用两个包的清单、覆盖运行目录或将密钥放入解压目录。

确认当前目录能直接看到 `compose.company-ai.local.yml`、`scripts/` 和 `deploy/company/Dockerfile.coolify`。服务器需预装 Docker Compose 并已有 `node:24-slim`。构建使用专属白名单，仅复制五份运行脚本和网关入口。若同名镜像已被使用，应另选新标签，同时修改下方命令和粘贴模板的 `image` 行，保留原标签用于回退。

下方 `--network=none --no-cache` 仅用于这份已备好 Node 基础镜像的公司网关。学校 API 通过 `deploy/Dockerfile.api` 安装 PaddlePaddle、OCR 模型及中文字体。日常升级保留学校构建缓存，源码中的 [OCR 镜像手册](linux-ocr-image.md)列出了依赖下载超时的处理方法。

```bash
set -eu
docker image inspect node:24-slim >/dev/null
docker build --pull=false --network=none --no-cache \
  -f deploy/company/Dockerfile.coolify \
  -t localhost/smartoa-company-gateway:v9-local.1 .
docker image inspect localhost/smartoa-company-gateway:v9-local.1 --format '{{.Id}}'
GATEWAY_ORIGIN=https://ai.example.com docker compose -f compose.company-ai.local.yml config --images
```

最后一行应为 `localhost/smartoa-company-gateway:v9-local.1`。在 Coolify 项目中新建 **Docker Compose Empty**，选择刚构建镜像的同一台主机和 Docker 引擎，把 [compose.company-ai.local.yml](../compose.company-ai.local.yml) **全文原样粘贴**并保存。该文件已设 `pull_policy: never`，无需上传镜像、连接 Git 或粘贴密钥。若平台强制拉取，先停止并核对拉取策略、目标 Docker 引擎及本地镜像标签。不要把公司镜像推到公共仓库。暂勿手动执行 `docker compose up`，由 Coolify 管理该实例。升级时先构建不同标签，待旧请求结束后在 Edit Compose File 中切换标签；回退前核对台账版本并切回保留的标签。

### 方式 B · 受控 Git 已有网关文件

选择包含本次文件的仓库版本，新增独立 Docker Compose 应用。Base Directory 为 `/`，Compose Location 为 `/compose.company-ai.yml`。此模板在目标机从源码构建，使用与方式 A 相同的运行权限和目录。勿上传运行目录、数据、密钥或完整客户文件。

### 两种方式共用的域名与验收

1. 设置 `GATEWAY_ORIGIN=https://ai.example.com`，不含端口、尾斜杠或路径。`GATEWAY_PROXY=coolify-proxy` 默认按内部容器名解析，需在该资源的网络中唯一对应实际代理，也可指定其固定私网 IPv4。`GATEWAY_UID`、`GATEWAY_GID` 默认均为 10042，有旧库时按文件属主填写。此资源不填学校密钥或 DeepSeek Key。
2. 给 `gateway` 服务分配域名。分栏时选 HTTPS、主机名 `ai.example.com`、目标容器端口 8080、路径留空。单栏填 `https://ai.example.com:8080`。实际访问走 HTTPS 443。[Coolify Compose 域名及端口说明](https://coolify.io/docs/applications/builds/docker-compose) 代理须保留 Host 并设置唯一的 `X-Forwarded-Proto: https`。无需对外开放 8080、17809 或 17810。避免自动滚动同时启动两个网关实例。
3. 部署后在允许的来源执行 `curl -fsS https://ai.example.com/gateway/v1/health`，预期 `{"status":"ok","mode":"gateway"}`。浏览器直接打开会触发来源保护。健康检查仅验证代理与公司台账，尚未调用 DeepSeek。公司后台约 30 秒应可选 `deepseek` 路由。

## 4. 公司授权、学校预检与四场景真机验证

1. 商务运营登记与现有 `CAMPUS_SCHOOL_CODE` **逐字相同**的校码和覆盖北京时间当月的合同。管理员分配该校给独立复核员。核准小额月套餐、输入和输出每百万 Token 的积分费率后，运营申请签发，独立复核员批准，运营下载套餐原件。已有本月有效授权时，沿用原签发主体和台账，核对序列号，不重复签发。早期单独命令行签发、测试签名或其他主体的授权不能直接接入。不能完成独立复核时，先做不涉及签发和付费的检查。
2. 商务运营进入「AI 网关与计费 → 路由与计价」，选该校和在线 `deepseek`，填每积分折算单价和每百万输入、输出 Token 的采购成本，保存并启用。签发专属学校密钥，只显示一次，形如 `sk_oa_…`。妥善交给学校 API 部署人员。成本字段与向学校收取的积分费率用途不同，缓存命中优惠等按供应商实际账单复核。
3. 已有匹配的签发公钥时保留挂载。否则分发独立副本，经独立渠道核对 SPKI DER 的 SHA-256 指纹，以只读方式挂入学校常驻 API 的 `/run/secrets/campus-license-public`，保证实际容器用户可读。仅在**隔离测试校且获准四项**时准备以下运行时增量，密钥单独设为受保护变量。保留原校码、数据库、微信、OCR 和无关变量，逐项检查已废弃的直连变量，不要全量覆盖环境。禁止将学校网关密钥传给构建、迁移、初始化和小程序。

   在学校 API 资源里检查 `CAMPUS_COMPANY_AI_KEY` 只对运行时可用。预览构建参数时只核对名称，若仍含 `--build-arg CAMPUS_COMPANY_AI_KEY`，先取消该变量的构建期可用设置并复核，保留受保护的运行时值。

```dotenv
CAMPUS_LICENSE_PUBLIC_KEY_FILE=/run/secrets/campus-license-public
CAMPUS_AI_ENABLED=1
CAMPUS_COMPANY_AI_URL=https://ai.example.com/gateway/v1
CAMPUS_COMPANY_AI_KEY=替换为公司签发给本校的完整密钥
CAMPUS_AI_SCENES=guide,contract,voucher,supplement
CAMPUS_AI_TIMEOUT_SECONDS=60
CAMPUS_AI_MAX_CONCURRENCY=1
CAMPUS_AI_REQUESTS_PER_MINUTE=5
```

4. 用现有 API 固定镜像及同等环境，覆盖入口仅执行 `python3 -B /app/container_api.py config --probe-db`，不启动第二个 API。要求退出码 0、`DEPLOY_CONFIG_OK: mode=school task=serve` 和 `DEPLOY_PROBE_OK` 同时出现。另验公钥、套餐和网关授权。按[学校部署手册](../deploy/coolify.md)提交备份验真、影响范围、维护窗口和回退点，获得批准后只更新目标 API。若仅获准引导，可用 `CAMPUS_AI_SCENES=guide`，其余场景保留待测。
5. 学校超级管理员在「AI 用量与账单 → 授权与充值」核对校码、账期、序列、积分和费率，先预览验签。已生效则跳过。月基础套餐导入后不可撤销，须经批准。部署变量控制场景上限，须先核对所有已发布开关，防止扩大范围时旧开关意外生效。到「AI 服务与模型 → 模型管理 → 场景开关」先只发布 `guide`，确认对应智能体已打开。通过后按获批顺序逐项发布其他场景。

### 真机操作与账单证据

确认微信体验版连接指定测试校，教师、财务分别用本人真实测试身份操作。先取得付费次数和总预算的确认。仅在允许写入的测试范围内使用合成材料，按试跑包内 `02-真机验收单.md` 逐项留证。

试跑包 `samples/` 中，01 和 02 发票合计 169.50 元，正常测试配 03 签收和 05 合同，06 与 07 按制度选用。04 差异签收为 158.20 元，仅在独立草稿核对 11.30 元差额，不与 03 同用，不强制提交。只向测试人员交接所需合成 PDF。遇到抬头、日期、重复票据或前置审批不符合要求，换合规合成样本，保留原校规则。禁止真实付款和入账。

| 场景 | 微信小程序操作 | 前提和影响 |
| --- | --- | --- |
| `guide` | 普通教师新建报账 → 直接手填 → 第 2 步选类别、填正金额 → 等清单出现 → 点「报账智能引导」 | 不需提交，可能自动保存云草稿 |
| `contract` | 被分派的财务在「财务核查 → 合同风险」点「合同风险语义分析」 | 有完整查看权限，合同初筛已启用，分析完成 |
| `voucher` | 财务在「发票与签收明细」点「票据异常解释」 | 识别完成且有发票或签收单，对应智能体已启用 |
| `supplement` | 财务在「逐份核对与处置」点「材料补正建议」 | 联审已完成，从此入口验证无需实际退回 |

后三项可复用带合同、发票和制度所需材料的合成待审单。若需从教师端新提交，先确认测试预算、审批人和通知对象，按正常流程办理至财务节点即可。无需为实测批准付款或归档。Web 可辅助核对，但缺少手机操作时该项真机结果仍为待测。

每项须核对新请求号、学校日志、公司流水的输入和输出 Token、实扣和释放，以及供应商账单。`pending + rule` 表示仍在等待，`ready + llm` 表示通过模型结果校验，`fallback + rule` 表示降级。健康接口、OCR、缓存命中均不能替代新增实测。记账延迟单列待核，不因等待重复点击。上游只接收任务、白名单证据和候选动作，不接收原件与学校密钥。保留人工复核。

每次预留 `(16384 × 输入费率 + 512 × 输出费率) / 1000000` 积分。例如费率 5 和 15 时预留 0.0896 分，随后按实际 Token 结算。两端使用同一请求号，只算一笔。失败校内释放预留，供应商可能仍有成本。两边状态不一致时先按[对账规范](company-ai-gateway.md)核查。不得使用普通学校密钥在命令行绕过校内流水。如需独立计费探测，另开[专用验收学校](company-gateway-probe.md)。

## 5. 失败时先查哪一层

| 现象 | 检查方法 |
| --- | --- |
| 学校 API 构建停在 `pip install`，日志显示 `ReadTimeoutError` | 先检查原 Web 与 API 健康和版本，确认未切流。核实构建机到日志所示包源的连通性，保留缓存及哈希校验后重试。此时无需轮换学校密钥、重建网关或恢复数据库。 |
| 网关启动时读入口脚本报 `EACCES` | 核对构建上下文中六份程序文件的读取权限和父目录的进入权限，确认镜像内实际运行 UID 可读。若解压后程序文件只有属主可读，在独立构建目录修正这些非敏感程序文件，再用新标签重建。不要放宽密钥、公司库或宿主挂载权限。 |
| 容器无法启动 | 先核对宿主机实际路径、UID/GID、文件权限、Ed25519 公钥、V7 台账签发指纹、网关根域名和路由 JSON。不要输出密钥。 |
| 容器健康，公网 403 | 用 curl，确认代理网络内 `getent ahostsv4 coolify-proxy` 或实际代理名只解析到一个 IPv4，并核对代理来源、Host、HTTPS 头和域名。不要关闭校验。 |
| 401、403 或路由不可选 | 分别核对学校密钥是否轮换、校码、当月套餐及序列号、路由心跳、价格快照、两边余额及场景发布状态。 |
| 502、超时或总是本地建议 | 核对供应商账号余额、模型名、出站 TLS、返回 JSON、用量和限频。相同证据成功可复用 24 小时，失败可复用 3 分钟。换测试事项时应改变证据条件。 |
| 需要暂停计费 | 先停学校场景、暂停公司路由。紧急情况停用学校密钥，学校部署回 `CAMPUS_AI_ENABLED=0`。旧授权和流水保留。 |

若学校健康、登录或原有业务异常，停止试跑并通知负责人。按获准方案仅回退本次新增的开关、路由、API 变量及挂载，保留签发资料、日志、账务与测试草稿。不可还原整库或清理在途数据。复验原 OA 服务、卷标识、读访问和余额。关闭电脑隧道不会暂停后台计费。

离线复验在装有 Node 24、OpenSSL、Docker Compose 和本地 `node:24-slim` 镜像的 Linux 测试机，从完整源码或 V9 公司程序包根目录运行 `node scripts/company-gateway-container-check.mjs`。脚本以独立标签构建镜像，用 `compose.company-ai.local.yml` 启动测试实例，挂载临时目录，在隔离内网用合成学校签名与模拟 TLS 上游验证代理、鉴权、扣费、重放和失败释放。未连接真实 Coolify、DeepSeek 或微信手机。
