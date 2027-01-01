# 知行校园源码交接与首次启动

这份说明适用于收到完整仓库的开发、测试和交付工程师。所有命令默认在仓库根目录执行。只有前端 ZIP、学校签名发行包或公司运营包时，直接按对应的交付资料办理，不要在生产机上构建源码。

## 1　按目标选入口

| 要完成的事 | 先打开 | 完成标志 |
| --- | --- | --- |
| 只看产品与操作方法 | [教师教程](guide-teacher.md)、[管理员手册](guide-admin.md)、[客户演示步骤](customer-demo.md) | 能描述首单及退回补件，无需学校账号 |
| 本机修改学校功能 | 下方 Windows 路径、[Web](../apps/web/README.md)、[微信小程序](../apps/miniapp/README.md) | Web、H5 和本地 API 可用，试点数据隔离 |
| 本机体验公司业务 | 下方公司演示路径、[运营操作](company-operations.md) | 独立演示库可登录，关闭进程后清空 |
| 私人服务器联调 | [Coolify 与 SSH 试跑](company-coolify.md)、[微信真机验收](mini-device.md) | 每个场景同时有真机结果、学校日志、对应公司流水和上游用量证据 |
| 公司正式运行与出包 | [正式生产环境部署说明指南](../正式生产环境部署说明指南.md)、[公司部署](company-deployment.md)、[学校专属交付包](company-school-package.md)、[运维手册](guide-ops.md) | 对应学校、合同、套餐、镜像版本、摘要和签名可核对 |
| 到校安装与升级 | [Linux 正式交付](linux-delivery.md)、[安装向导](school-install.md)、[签名版本管理](school-release.md) | 学校可登录并改密，完成上网入口、权限、业务及恢复核验 |
| 接管已有学校 | [数据迁移](schema-migrations.md)、[备份与恢复](school-operations.md) | 有版本与恢复点记录，切换后仅一处可写 |
| 改动后复测 | [质量保障](../qa/README.md)、[试点演练](pilot-deployment.md) | 各项退出码为 0，未验证的外部依赖单独登记 |
| 修改审批、财务或 UI 后发版 | [OCR 镜像复用与超时排查](linux-ocr-image.md)、[RC4.1 升级与回退](rc4.1-delivery.md) | 构建时复用稳定的依赖，交付前确认目标版本、模型摘要和中文预览 |
| 发布前复验 | [固定 WSL 验收](linux-release-lab.md)、[隔离灾备](linux-dr.md) | RC4.1 的冷构建脚本会拒绝中文样例挂载。先做[容器联调](container-deployment.md)，双 WSL 与物理异机恢复分别留证 |

## 2　先核对交接内容

- 需要包含 `apps/`、`services/`、`scripts/`、`contracts/`、`infra/`、`deploy/`、`vendor/`、`qa/`、`output/`、根目录启动脚本及锁文件。`vendor/` 中有来源校验依赖。生成带截图的手册和验证演示包依赖 `output/` 中已登记的样例文件。仓库外的两套 Nexus 工程不参与日常构建。
- 使用团队审核过的源码提交。请不要把工作电脑整目录发给他人。排除 `.local/`、公司台账、真实学校 data 目录、环境文件、数据库、密钥、凭据、员工名册、真机 AppSecret、登录二维码、真实票据和原始日志。核对 `output/`、`outputs/` 中的历史报告与截图能否向接手方提供，只给学校发校方材料。对有访问限制的内容单独授权交接。
- 在已安装 Node 的根目录运行 `node scripts/markdown-audit.mjs` 检查本地文档引用及迁移编号。打开[全量目录](../DOCUMENTS.md)查找各模块。以 [version-baseline.json](../version-baseline.json) 核对应用版本、接口、迁移和依赖，历史记录只代表当时环境。学校业务数据库与公司 SQLite 运营台账分开升级。
- 学校应用基线 `1.0.0-rc.4.1`、接口 `0.49.0`、学校数据库 `050`、公司台账 `V7` 分别核对。工具包文件名中的 V9、V10 和[商业交付 V11 验收记录](../output/商业交付V11/验收记录.md)属于不同批次，无法据此推断服务器已部署版本。V11 记录包含不同快照的补测，正式候选仍须按同一提交复验。

## 3　首次运行学校演示

建议开发机使用 Windows x64、PowerShell 7.2 以上、JDK 25、Maven 3.9.11、Node.js 24 或 26、npm、uv、Git。将 `JAVA_HOME` 指向 JDK，并把可执行文件加入当前用户的 PATH。在新目录中运行，预留首次下载 MySQL、Python、Maven 依赖和 OCR 模型的网络访问。下列命令若有错误请先停止并修复，勿沿用半成品。

```powershell
Get-Command pwsh,java,javac,mvn.cmd,node,npm.cmd,uv,git
java -version
mvn.cmd -version
node --version
npm.cmd ci --ignore-scripts --prefix apps/web
npm.cmd ci --ignore-scripts --prefix apps/miniapp
uv venv --python 3.14 .local/venv
uv pip install --python .local/venv/Scripts/python.exe -r services/risk/requirements-win-dev.lock
pwsh -NoProfile -File scripts/setup-ocr.ps1 -Smoke
pwsh -NoProfile -File scripts/build.ps1
.\campus.cmd start
.\campus.cmd status
.\campus.cmd check
```

- `scripts/setup-ocr.ps1` 另建 Python 3.12 识别环境并校验检测和识别模型。`scripts/build.ps1` 在 `.local/m2` 维护 Maven 缓存。已有完整缓存时才使用 `.\campus.cmd build` 或 `scripts/build.ps1 -Offline`。
- `campus.cmd start` 使用本机开发配置，按需准备[独立 MySQL 8.4](../infra/MYSQL-WINDOWS.md)。只在开发机运行。若 13306 已被其他实例占用，先核实用途，不连接使用中的学校库。这里不要求安装 Docker 或 Redis。
- 访问 [Web 5173](http://127.0.0.1:5173/) 或 [H5 5174](http://127.0.0.1:5174/)。用 [8080 状态](http://127.0.0.1:8080/api/v1/status) 和 [8010 试算健康](http://127.0.0.1:8010/health) 分别定位 API 与本地服务。H5 是构建结果，修改后运行 `npm.cmd --prefix apps/miniapp run build:h5` 再刷新。
- 首次使用新试点库，按账号在本机查看 `.local/campus-accounts.txt`。先用 `root` 确认部门、配额、制度和审批配置，再按[演示说明](customer-demo.md)操作。用 `teacher` 提交，在 Web 按 `head → finance → leader → principal` 核对默认四级审批。新库没有原开发电脑的单据，演示人员表仅用于预检。
- 查看日志请到 `.local/run/`，不发送完整日志或口令文件。结束本次演示使用 `.\campus.cmd stop`。此命令会停止本机项目服务和所管试点库，不清理其数据。

### 微信小程序

桌面模拟使用 `apps/miniapp/dist/build/mp-weixin`。真机试点需按[真机验收](mini-device.md)准备测试 AppID 和手机可访问的 HTTPS 服务根地址，配置 `apps/miniapp/.env.device.local`，运行 `npm.cmd --prefix apps/miniapp run build:device`，导入 `apps/miniapp/dist/device/mp-weixin`。不要把学校服务端密钥放入前端构建。H5 与离线回调测试无法验收微信真机授权、相机和订阅推送。

四场景真机联调使用独立的学校模式实例。微信仍访问学校 HTTPS 域名，学校常驻 API 经公司 AI 网关调用。先在普通教师端验证报账智能引导，再由有权限的财务人员在合成待审单上核对合同风险语义分析、票据异常解释和材料补正建议。开通条件见[学校管理控制台](admin-console.md)。禁用模型增强时可继续验证本地规则与人工复核。

## 4　独立运行公司演示

使用 Node.js 24 或 26。新目录先运行上一节的 Web 依赖安装命令。公司端与学校端共享前端依赖，构建目标、登录身份、数据库和端口各自独立。

```powershell
npm.cmd --prefix apps/web run build:company
node scripts/company-demo.mjs --self-test
node scripts/company-demo.mjs
```

按终端本地提示访问演示地址、领取临时演示账号。勿上传真实客户资料或将此进程公开。按 Ctrl+C 结束。正式部署从[公司运营中心部署说明](company-deployment.md)开始，按[多因素认证](company-mfa.md)独立激活。校园 `root` 账号不具备公司运营权限。

## 5　准备交付文件

源码、公司内部运营包、学校通用工具和某校专属 tar 分开保管。学校工具用于核验输入、交付和后续维护。某校的 tar 与对应的正式交付单绑定，禁止拿去安装另一所学校。工具包和演示包都不能替代实际发行镜像。

1. 签名发行需要有可核对提交标识且工作区干净的 Git 仓库。仅有源码压缩包时可阅读、开发和做离线检查，向发布岗取得对应的 Git 提交后再签发。先运行 `node scripts/release-baseline.mjs --clean` 核对版本、API、SQL 和构建输入。发布岗在受控构建机运行 `node scripts/school-issue.mjs --help`，准备本校四个应用镜像和新装需要的单独签名 MySQL 镜像。构建、签名和校验沿用[发行库说明](company-school-package.md)。私钥保留在签名环境。
2. 运营服务只读访问发行库和独立的发行公钥。商务运营确认合同与当月授权，选待回执的正式交付单下载专属 tar。公司端的生成记录和校方的签收结果分开核实。
3. 校方在浏览器离线生成 `site.json`。准备独立获得的校码、交付单摘要、验签公钥和可信安装工具。Linux 现场在工具包根目录运行 `bash scripts/school-linux.sh --help`。按[Linux 部署手册](linux-delivery.md)先做预检，确认窗口与配置后再授权写入。不要执行来包里附带的程序。
4. 现场验收校方证书和续期、版本、管理员改密、授权与剩余额度，完成[首笔业务](school-onboarding.md)和[备份恢复](school-operations.md)。保留证据及未验项，另约升级与回退演练时间。

## 6　修改与复测

| 改动区域 | 主要源码 | 最先复测 |
| --- | --- | --- |
| 学校服务、权限、审批 | `apps/api/src/main/java/cn/campus/office/`、[接口](campus-api.openapi.json) | `pwsh -NoProfile -File scripts/build.ps1 -ApiOnly` |
| Web、公司页和小程序 | `apps/web/src/`、`apps/web/company/`、`apps/miniapp/src/`、`apps/shared/` | `npm.cmd --prefix apps/web test`、`npm.cmd --prefix apps/miniapp test`，公司页另构建 `build:company` |
| 风控与识别 | [规则与接口](../services/risk/README.md)、[OCR](../services/risk/OCR.md) | `.local\venv\Scripts\python.exe -B -m pytest -q services/risk/tests services/paddle_ocr/tests`，另跑 OCR 冒烟 |
| 数据库结构 | [SQL 脚本](../infra/mysql/init)、[迁移说明](schema-migrations.md) | 核验迁移清单、应用及备份授权、历史原件还原和新旧版本兼容性 |
| 公司与学校交付 | `scripts/`、`deploy/` | `node --test scripts/school-host-check.test.mjs scripts/school-install.test.mjs`，再按 Linux 交付说明验证目标机 |

完整离线验收还需要 Edge、Playwright、OpenSSL、已缓存的试点 MySQL 压缩包和 OCR 模型。校方演练通过 PATH 上的 `python` 读取 Excel。重制手册使用 markdown-it-py，重制演示 PDF 还需 ReportLab。以下是新 Windows 验证机的可选准备步骤，联网安装一次后，在后续验证终端重新设置环境变量即可。使用独立工具目录，避免改动业务依赖锁文件。

```powershell
uv venv --python 3.13 .local/handoff-tools
uv pip install --python .local/handoff-tools/Scripts/python.exe openpyxl==3.1.5 markdown-it-py==4.0.0 reportlab
npm.cmd install --prefix .local/browser-tools --ignore-scripts --no-save --no-package-lock playwright@1.62.1
$env:Path = (Resolve-Path .local/handoff-tools/Scripts).Path + ';' + $env:Path
$env:NODE_PATH = (Resolve-Path .local/browser-tools/node_modules).Path
Get-Command python,openssl
python -c "import openpyxl, markdown_it"
node -e "require('playwright')"
```

OpenSSL 可使用 Git for Windows 自带版本，按实际位置添加其可执行文件目录至当前终端 PATH。这些临时路径仅用于本机开发测试终端。首次复验学校流程保留 `-Build`，否则需已存在对应临时构建件。

```powershell
pwsh -NoProfile -File scripts/pilot-check.ps1 -Phase Build
pwsh -NoProfile -File scripts/school-check.ps1 -Build -Operations -OnboardingUI
```

查看 `.local/verification/runs/` 下对应批次的 `summary.json` 和分阶段日志。复验业务范围见[首校验收单](company-launch.md)。审批、归档、对账、备份和恢复需要实际结果，单独看到健康响应不能代替业务验收。

## 7　排错与交接签收

| 现象 | 先检查 |
| --- | --- |
| 首次离线构建失败 | 缓存是否齐全、JDK 和 Maven 是否实际使用同一版本。新机先使用可联网的首次构建 |
| 5173 已占用 | `campus.cmd start` 已启动 Web，勿重复运行独立的 `vite dev` |
| 5174 无法访问 | 是否生成 `apps/miniapp/dist/build/h5/index.html`，检查本机端口和 Vite 代理 |
| OCR 失败而试算正常 | 两个 Python 环境不同。核对 3.12 虚拟环境、锁文件、模型摘要与可用内存 |
| 从源码升级成功，旧工具却拒绝版本 | 检查签发端、学校工具及公司端是否都支持 `1.0.0-rc.4.1`。源码文档的更新不会改写历史 ZIP、HTML 手册或签名包 |
| 生产新装提示已有数据 | 先停止建校，核实实例身份和备份，再走已有学校的接管升级流程 |
| 公司与学校都能登录但 AI 未启用 | 校码、当月授权、网关地址、各校独立密钥、积分和 Web 场景开关须一致 |
| 看不到历史报告中的图片或日志 | 查阅[索引](../DOCUMENTS.md)标记的原始引用，按当前工具重跑并保留脱敏证据 |

交接双方记录源码提交标识、实际部署版本、学校校码、签名指纹核对人、最近可恢复时点、恢复耗时、未验项目、负责人及确认日期。由接手人独立完成至少一次启动、一笔退回补正后归档和一次隔离恢复。
