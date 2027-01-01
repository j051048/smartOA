# 校园智慧办公 · 质量保障（QA）

全新验证机先按[源码交接](../contracts/source-handoff.md)准备前端、Java、浏览器与两个 Python 环境。交付前在项目根目录运行 `node scripts/markdown-audit.mjs`，核对文档索引、源码链接大小写、版本及迁移文件。校级发行包和 Linux 相关离线用例位于 `scripts/*.test.mjs`，Windows 离线回归通过 `scripts/pilot-check.ps1 -Phase Build` 一并执行。按[首校验收清单](../contracts/company-launch.md)单独记录现场 Linux、正式域名、真实网关和微信真机验证。

本目录提供跨 Web、微信小程序、Java API、Python 服务的可重复自动化质量测试。CI 配置位于 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)，在推送到 `main`、`pull_request` 和 `workflow_dispatch` 时运行。仓库令牌只读，不依赖部署环境、外部服务或任何密钥。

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
| 6 | 测试自动化 | `test-automation` | 统一编排器、九域顺序与文件映射自检、`--list`/`--domain` CLI、测试资产规范、既有 JUnit/Node/Python 资产接入 CI；push/PR/手动触发、只读令牌、并发取消、QA matrix 与九域逐项一致、`quality-gate` 聚合 `backend/web/miniapp/services/qa/sources`、依赖快照、action 版本固定、锁文件与 README 本地链接 | `qa/tests/test-automation.test.mjs`、`qa/tests/ci-automation.test.mjs`、`qa/run-all.mjs`、`.github/workflows/ci.yml` |
| 7 | 兼容性测试 | `compatibility` | Node 22/24（Web）、Node 24（小程序）、Java 25、Python 3.13 兼容矩阵；锁文件与包清单同步、脚本可用性、移动端 viewport、中文 lang、UTF-8 严格解码且无 NUL 字节 | `qa/tests/compatibility.test.mjs`、CI 兼容矩阵 |
| 8 | 专项测试 | `specialized` | 无障碍静态专项（图片 alt、非正数 tabindex、按钮可访问名称）；OCR 与本地合同规则 Agent 的本地确定性黄金集：OCR 合法/非法结构与失败关闭，合同高风险/公平/学校为乙方/稀疏/低置信度/提示注入六类结论；断言无外部模型/网络依赖并保留人工复核优先 | `qa/tests/specialized.test.mjs`、`qa/tests/ai-specialized.test.mjs`、`qa/ai/ocr-golden.json`、`qa/ai/contract-golden.json`、`qa/python/test_ai_evaluation.py` |
| 9 | 数据测试 | `data` | 迁移编号连续、命名与 `application-local.yml` 的 `schema-locations` 一致；表数量基线与名称唯一、每表主键、InnoDB；外键引用目标存在且数量基线；禁止破坏性 DDL/LOAD DATA/OUTFILE/DUMPFILE，`INSERT ... SELECT` 必须带 WHERE 与非字面量约束 | `qa/tests/data.test.mjs` |

九个领域按上表顺序固定，id 分别为 `functional`、`api`、`performance`、`reliability`、`security`、`test-automation`、`compatibility`、`specialized`、`data`。其中“测试自动化”包含测试编排自检与持续集成治理，“专项测试”包含无障碍静态检查与本地 AI 金样评测。

## 专项测试：AI 与 OCR 金样说明

- 黄金集位于 `qa/ai/ocr-golden.json` 与 `qa/ai/contract-golden.json`，固定 `schema: qa-ai-golden-v1`、`fixture_version: 1`、`mode: local-deterministic`。OCR 规范 v1 共 9 个样例（2 个合法、7 个拒绝）；合同规则 Agent 共 6 个样例（涵盖高风险、公平否定条款、学校为乙方、稀疏输入、低置信度与提示注入）。
- `qa/python/test_ai_evaluation.py` 真正调用 `services.paddle_ocr.engine.normalize_result` 和 `services.risk.contract_agent.analyze` 比对黄金输出；`qa/tests/ai-specialized.test.mjs` 校验样例结构、覆盖、安全边界声明与源码不引入外部模型/网络依赖。
- 当前 AI 测试是**本地确定性**评测：未调用外部大模型，合同结论来自只读本地规则初筛并始终提示人工复核，不是对真实 LLM 创造性、事实正确性或长上下文能力的评测；外部 LLM/RAG/Agent 评测、AI 自动生成用例/定位缺陷/自愈自动化的接入仍属后续扩展。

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

- **API · Java 25 / Maven**：运行全部 JUnit（含安全票据不泄露令牌、办公室账号与维修人员隔离测试）。
- **Web · Node 22 / 24**：`npm ci`、单元测试、类型检查与 Vite 生产构建。
- **Miniapp · Node 24**：`npm ci`、单元测试、类型检查、微信小程序与 H5 构建。
- **Python services**：安装风控开发依赖（含 Pillow 用于 OCR 假引擎测试），运行风控、OCR、QA Python 测试；其中 `qa/python/test_api_integration.py` 执行真实 FastAPI 应用的内存接口测试，`qa/python/test_ai_evaluation.py` 执行 AI 黄金集评测。
- **QA matrix**：九个领域各自独立运行，单个领域失败不遮蔽其他领域结果；matrix 必须与规范 id 顺序逐项一致。`specialized` 任务同时执行无障碍静态检查与 AI 黄金集/安全边界检查。
- **Dependency source check**：运行 `python scripts/check-sources.py` 校验依赖源码快照。
- **quality-gate**：`if: always()` 聚合 `backend`、`web`、`miniapp`、`services`、`qa`、`sources` 六个上游任务结果，只有全部为 `success` 才通过。它保证 Python 侧真正执行黄金集评测与接口集成测试，不会因某个矩阵任务失败而被跳过。

## 边界与限制

本项目在无部署环境、无密钥、无外网的条件下运行，能力边界如下：

- **未调用外部大模型**：专项测试中的 AI 用例只覆盖本地 OCR 证据规范化与本地合同规则 Agent；不访问真实模型服务，也不评测云端 LLM/RAG/Agent 的生成质量、幻觉率或延迟。
- **没有真实压测**：性能测试为单机确定性基准、重复性和宽松时间预算，不代表高并发生产容量、长稳或负载/压力测试结论。
- **没有渗透测试**：安全测试是静态配置、源码约束、最小权限与自动化用例，不替代授权渗透测试、漏洞扫描或合规审计。
- **没有真实 MySQL**：数据测试对迁移 SQL 做静态结构和规则检查，不连接真实 MySQL 实例，也不执行迁移、备份恢复、事务隔离或真实查询计划验证。
- **没有真实浏览器 E2E**：Web 测试以 Node 纯函数/共享模块单测和静态无障碍检查为主，不启动浏览器，不覆盖真实点击流、跨浏览器渲染或移动端真机兼容。
- **不启动真实后端、微信、对象存储或 OCR 模型**：API接口与可靠性用例使用 FastAPI 内存传输与测试替身引擎，黄金集为合成文本；真实外部服务连通性需在部署/预发环境另行验收。

## 前端视觉与交互回归

在仓库根目录运行下列命令。该专项独立于九域 Node 测试，复用本机 Playwright 和 Edge。脚本优先查找本地 Codex 运行时，也可使用 Node 能解析的 `playwright`。三端均读取本地构建产物，浏览器拦截页面请求，使用固定时间和合成数据，无需启动预览、登录学校或连接数据库。

```powershell
npm.cmd --prefix apps/web run build
npm.cmd --prefix apps/web run build:company
npm.cmd --prefix apps/miniapp run build:h5
node scripts/visual-regression.mjs
```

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
