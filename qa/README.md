# 校园智慧办公 · 质量保障（QA）

全新验证机先按[源码交接](../contracts/source-handoff.md)准备前端、Java、浏览器与两个 Python 环境。交付前在项目根目录运行 `node scripts/markdown-audit.mjs`，核对文档索引、源码链接大小写、版本及迁移文件。校级发行包和 Linux 相关离线用例位于 `scripts/*.test.mjs`，Windows 离线回归通过 `scripts/pilot-check.ps1 -Phase Build` 一并执行。按[首校验收清单](../contracts/company-launch.md)单独记录现场 Linux、正式域名、真实网关和微信真机验证。

本目录提供跨 Web、微信小程序、Java API、Python 服务的可重复自动化质量测试。CI 配置位于 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)，在推送到 `main`、`pull_request` 和 `workflow_dispatch` 时运行。仓库令牌只读。CI 使用隔离的测试数据，无需学校生产凭据或付费模型密钥。首次安装依赖、拉取基础镜像和准备 OCR 文件需要可用的下载源。

领域映射、测试入口和覆盖范围统一维护在 [`qa/domains.mjs`](domains.mjs)，运行编排器为 [`qa/run-all.mjs`](run-all.mjs)。CI 的 QA matrix、文档自检和结果汇总都严格使用项目的**标准九大领域**，每个测试文件只归属一个领域，避免重复计算或擅自新增、合并领域。

四个 AI 场景在[本机网关检查](../output/公司网关Coolify/验收记录.md)中对应五项任务，发票和签收分开测试。在源码根目录运行 `node scripts/company-gateway-probe.mjs`（不带参数）使用合成台账和本机回环 TLS。真实调用另按[试跑说明](../contracts/company-coolify.md)逐项授权，测试需区分离线模拟、Web 和真实微信结果。

## 标准九大领域

| # | 领域 | id | 守护内容 | 主要入口 |
|---|------|----|----------|----------|
| 1 | 功能测试 | `functional` | 通知、预算编制、审批代理、报账草稿、共享进度映射的完整业务链路；冒烟、回归与边界场景（随机分金额往返、额度舍入、预警线、扫描回填金额/页码/重复字段/合并长度） | `qa/tests/functional.test.mjs`、`qa/tests/boundary.test.mjs`、Java JUnit、Web/小程序单元测试 |
| 2 | API接口测试 | `api` | OpenAPI 3.1 契约结构与 `$ref`/参数/2xx/`operationId`；`security: []` 与服务端公开白名单；OCR → 风控跨服务接口交互、风险阈值可配置与失败关闭；测试替身引擎的协议、认证和错误不回显 | `qa/tests/api.test.mjs`、`qa/python/test_api_integration.py`（接口配置与 pytest） |
| 3 | 性能测试 | `performance` | 金额解析、预算计算、5000 人通知筛选、扫描计划生成的单机吞吐基准与宽松时间预算 | `qa/tests/performance.test.mjs` |
| 4 | 可靠性测试 | `reliability` | 空/畸形报告安全降级、输入只读、幂等与冲突不抛异常、微信绑定防重入与非法链接拒绝、网络异常/非 Error 拒绝后恢复、超限拒绝、配置校验失败关闭、OCR 忙碌时 503 与槽位释放、未知投递数据不误报 | `qa/tests/reliability.test.mjs`、`qa/python/test_risk_quality.py`、`qa/python/test_api_integration.py` |
| 5 | 安全测试 | `security` | 本机监听、异常细节不泄露、数据库 TLS、无硬编码密码、Spring Security 默认拒绝、票据不泄露令牌、办公室账号与维修人员隔离、最小权限、凭据模式扫描、敏感文件忽略、提示注入不成为指令 | `qa/tests/security.test.mjs`、`apps/api/src/test/.../OfficeSecurityQaTest.java` |
| 6 | 测试自动化 | `test-automation` | 统一编排器、九域顺序与文件映射自检、`--list`/`--domain` CLI、测试资产规范、既有 JUnit/Node/Python 资产接入 CI；push/PR/手动触发、只读令牌、并发取消、QA matrix 与九域逐项一致、`quality-gate` 聚合 `backend/web/miniapp/services/qa/sources/release/delivery`、依赖快照、action 版本固定、锁文件与 README 本地链接 | `qa/tests/test-automation.test.mjs`、`qa/tests/ci-automation.test.mjs`、`qa/run-all.mjs`、`.github/workflows/ci.yml` |
| 7 | 兼容性测试 | `compatibility` | Node 22/24（Web）、Node 24（小程序）、Java 25、Python 3.13 兼容矩阵；锁文件与包清单同步、脚本可用性、移动端 viewport、中文 lang、UTF-8 严格解码且无 NUL 字节 | `qa/tests/compatibility.test.mjs`、CI 兼容矩阵 |
| 8 | 专项测试 | `specialized` | 无障碍静态专项（图片 alt、非正数 tabindex、按钮可访问名称）；OCR 与本地合同规则 Agent 的本地确定性黄金集：OCR 合法/非法结构与失败关闭，合同高风险/公平/学校为乙方/稀疏/低置信度/提示注入六类结论；断言无外部模型/网络依赖并保留人工复核优先 | `qa/tests/specialized.test.mjs`、`qa/tests/ai-specialized.test.mjs`、`qa/ai/ocr-golden.json`、`qa/ai/contract-golden.json`、`qa/python/test_ai_evaluation.py` |
| 9 | 数据测试 | `data` | 迁移编号连续、命名与 `application-local.yml` 的 `schema-locations` 一致；表数量基线与名称唯一、每表主键、InnoDB；外键引用目标存在且数量基线；禁止破坏性 DDL/LOAD DATA/OUTFILE/DUMPFILE，`INSERT ... SELECT` 必须带 WHERE 与非字面量约束 | `qa/tests/data.test.mjs` |

九个领域按上表顺序固定，id 分别为 `functional`、`api`、`performance`、`reliability`、`security`、`test-automation`、`compatibility`、`specialized`、`data`。其中“测试自动化”包含测试编排自检与持续集成治理，“专项测试”包含无障碍静态检查与本地 AI 金样评测。

## 专项测试：AI 与 OCR 金样说明

- 黄金集位于 `qa/ai/ocr-golden.json` 与 `qa/ai/contract-golden.json`，固定 `schema: qa-ai-golden-v1`、`fixture_version: 1`、`mode: local-deterministic`。OCR 规范 v1 共 9 个样例（2 个合法、7 个拒绝）；合同规则 Agent 共 6 个样例（涵盖高风险、公平否定条款、学校为乙方、稀疏输入、低置信度与提示注入）。
- `qa/python/test_ai_evaluation.py` 真正调用 `services.paddle_ocr.engine.normalize_result` 和 `services.risk.contract_agent.analyze` 比对黄金输出；`qa/tests/ai-specialized.test.mjs` 校验样例结构、覆盖、安全边界声明与源码不引入外部模型/网络依赖。
- 此处只检查本地证据规范与合同规则，保留人工复核。公司网关模拟、付费模型的效果评测与实际扫描识别需分别记录。

## 本地运行

需要 Node.js 22.12+ 或 24（与 CI 一致）。QA Node 测试直接导入共享 TypeScript 逻辑和测试夹具，不需要安装 npm 依赖。

```powershell
# 列出九域及对应文件
node --experimental-strip-types qa/run-all.mjs --list

# 按领域单独运行（CI 即按此方式拆分为九个独立矩阵任务）
node --experimental-strip-types qa/run-all.mjs --domain functional
node --experimental-strip-types qa/run-all.mjs --domain api
node --experimental-strip-types qa/run-all.mjs --domain performance
node --experimental-strip-types qa/run-all.mjs --domain reliability
node --experimental-strip-types qa/run-all.mjs --domain security
node --experimental-strip-types qa/run-all.mjs --domain test-automation
node --experimental-strip-types qa/run-all.mjs --domain compatibility
node --experimental-strip-types qa/run-all.mjs --domain specialized
node --experimental-strip-types qa/run-all.mjs --domain data
```

```powershell
# Python 风控、OCR 边界、API接口与专项测试 AI 黄金集（含 qa/python）
python -m pip install -r services/risk/requirements-dev.txt
python -m pytest -q services/risk/tests services/paddle_ocr/tests qa/python
```

```powershell
# 完整构建与既有测试
scripts/build.ps1
```

## CI 任务与质量门禁

| 任务 | 检查内容 |
| --- | --- |
| `backend` | Java 25、Maven 和 JUnit，含权限隔离测试 |
| `web` | Node 22、24 分别执行学校与公司端测试和构建、资源体积检查及离线演示自检。Node 24 额外运行公司 HTTPS 与本机网关模拟 |
| `miniapp` | Node 24 单元测试、类型检查、微信构建、`check:mp-weixin` 兼容性和包体检查、H5 构建 |
| `services` | Python 3.13 下运行风控、OCR 与 `qa/python`，含 FastAPI 内存接口和 AI 黄金集 |
| `qa` | 九个领域分别执行，单个失败保留其他领域结果 |
| `sources` | `python scripts/check-sources.py` 和 `python -B vendor/nexus/verify.py` 核对依赖快照、许可与复用文件 |
| `release` | 干净检出运行 `node scripts/release-baseline.mjs --clean`、`node --test scripts/*.test.mjs`，再用 `bash scripts/school-migrate-ci.sh` 验证 MySQL 8.4 新校建库、旧库迁移与授权 |
| `delivery` | 静态检查 Compose 后运行 `python -B scripts/container-check.py --live --journey`，检验四个镜像、隔离数据库、TLS、OCR、Chromium 首单流程、加密备份及恢复 |

`quality-gate` 通过 `if: always()` 汇总以上八组上游任务。全部返回 `success` 才放行。核对目标提交对应的运行结果，勿将任务定义或本机单项通过记作线上验收通过。

## 边界与限制

- 九域中的 `data` 静态检查迁移，`performance` 使用单机基准，`security` 校验权限与配置。生产容量的真实压测和授权渗透测试需独立进行。真实 MySQL 由 `release` 和 `delivery` 另行覆盖。
- 黄金集未调用外部大模型。轻量 OCR 测试使用模拟引擎和合成证据。冷构建时若在下载 PaddlePaddle 阶段超时，先按[镜像交付手册](../contracts/linux-ocr-image.md)定位失败层。恢复后重跑交付任务，分别检查扫描图片推理、中文 PDF 渲染与文本提取。缓存命中不证明无缓存构建可用。
- 真实浏览器 E2E、微信编译产物和真机分别记录。私人服务器的复验还需核对目标版本和业务数据，真实相机、订阅消息、正式网关账单与现场灾备按[首校验收清单](../contracts/company-launch.md)留证。

## 前端视觉与交互回归

在仓库根目录运行下列命令。该专项独立于九域 Node 测试，复用本机 Playwright 和 Edge。脚本优先查找本地 Codex 运行时，也可使用 Node 能解析的 `playwright`。三端均读取本地构建产物，浏览器拦截页面请求，使用固定时间和合成数据，无需启动预览、登录学校或连接数据库。

```powershell
npm.cmd --prefix apps/web run build
npm.cmd --prefix apps/web run build:company
npm.cmd --prefix apps/miniapp run build:h5
node scripts/visual-regression.mjs
```

- 学校模块专项在安装 Web 依赖后单独运行 `node apps/web/tests/school-settings-ui.mjs`，核对选择、发布与服务端回显。
- 用例涵盖学校和公司登录、移动端登录及防连点、工作台、应用抽屉、日程编辑及放弃确认、加载与失败重试、窄屏导航。另检查快捷键与输入法、焦点归还、跨业务搜索、优先级筛选、常用服务的账号隔离及存储失败、数字变化、减少动态效果和多档视口溢出。移动端截图来自 H5，微信真机需另验。
- 默认对照 `qa/visual/expected` 的 23 张基准图，实际截图放在 `.local/verification/visual`。尺寸不同、任一通道差值超过 16 的像素占比大于 0.03%、未预期请求、页面异常或操作断言失败都会报错。
- 登录页检查初始 JS 和 CSS 合计小于 400 KB，工作台回归包含预算流水趋势、财务与领导岗位、周月切换、鼠标拖动排序、快捷搜索与审批、减少动效和键盘焦点。每次记录 `.local/verification/visual/accessibility.json`，请假和报修额外检查缺项定位、焦点与窄屏滚动。抽查可见实色文字对比度及按钮名称。普通文字要求 4.5∶1，大字 3∶1。渐变插画、禁用态和读屏效果另做人工复核。
- 业务回归使用隔离测试数据。先按下方及脚本说明准备测试服务，在独立的 PreviewTest 执行 `node scripts/material-preview-check.mjs --mobile` 和 `--desk`，在 ReviewTest 执行 `--formal --web-review`。WechatTest 的业务脚本逐个运行，附加 `--ui` 可复核双端。各脚本共用端口时需串行执行。
- 基准环境为 Windows、Edge 159.0.4402.78、中文字体、设备像素比 1。浏览器或字体不同可能导致栅格化差异。跨环境可先运行 `node scripts/visual-regression.mjs --capture` 做操作检查和截图。请在一致的环境中逐图核对，确认预期改动后再显式执行 `node scripts/visual-regression.mjs --update` 更新基准，随后重跑默认比对。

快捷审批的写操作另在隔离库中验证。沿用 `scripts/pilot-check.ps1` 的 Formal 和 Finance 阶段。Web 专项检查财务红灯、取消确认、另一终端先签、工作台原位审批和批量冲突。移动专项检查审批直达、应用与业务记录组合搜索、退回补件及归档。

## 维护约定

- 任何依赖源码快照的**有意**更新，必须同步更新 `vendor/sources.json` / `vendor/wxjava/sources.json` 的计数与摘要，避免校验脚本与 CI 漂移。
- 新增限流、白名单或公开端点时，必须同时更新 OpenAPI 与 `OfficeSecurity`；契约测试会拦截不一致。
- 新增数据库迁移文件时，必须同时加入 `application-local.yml` 的 `schema-locations`；数据测试会拦截漏配、编号断档、重复表名与悬空外键。
- 新增/修改 QA 测试文件时，同步更新 `qa/domains.mjs` 映射、CI matrix、本说明以及 `qa/tests/test-automation.test.mjs` 的基线；九域顺序与命名以 `qa/domains.mjs` 为准，不得新增、合并或改名标准领域。
- 修改 AI 黄金集时，必须同步复核 `qa/ai/*.json`、`qa/python/test_ai_evaluation.py`、`qa/tests/ai-specialized.test.mjs` 的样例 ID、数量基线与安全边界说明；注入样例只用于验证"不作为指令执行"，不得加入真实密钥、真实合同或个人隐私。
