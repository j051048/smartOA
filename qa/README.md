# 校园智慧办公 · 质量保障（QA）

本目录提供跨 Web、微信小程序、Java API、Python 服务的可重复自动化质量测试。CI 配置位于 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)，在 `push`、`pull_request` 和 `workflow_dispatch` 时运行；仓库令牌只读，不依赖部署环境、外部服务或任何密钥。

领域映射、测试入口和覆盖范围统一维护在 [`qa/domains.mjs`](domains.mjs)，运行编排器为 [`qa/run-all.mjs`](run-all.mjs)。CI 的 QA matrix、文档自检和结果汇总都以这九项为标准，避免出现"各自命名、重复计算"的领域划分。

## 标准九大领域

| # | 领域 | id | 守护内容 | 主要入口 |
|---|------|----|----------|----------|
| 1 | 功能测试 | `functional` | 通知、预算编制、审批代理、报账草稿、共享进度映射的完整业务链路；冒烟、回归与边界场景（随机分金额往返、额度舍入、预警线、扫描回填金额/页码/重复字段/合并长度） | `qa/tests/functional.test.mjs`、`qa/tests/boundary.test.mjs`、Java JUnit、Web/小程序单元测试 |
| 2 | 接口与集成测试 | `api-integration` | OpenAPI 3.1 契约结构与 `$ref`/参数/2xx/`operationId`；`security: []` 与服务端公开白名单；OCR → 风控跨服务数据交互、风险阈值可配置与失败关闭；测试替身引擎的协议、认证和错误不回显 | `qa/tests/api-integration.test.mjs`、`qa/python/test_api_integration.py`（服务配置与 pytest） |
| 3 | 性能与稳定性测试 | `performance-reliability` | 金额解析、预算计算、5000 人通知筛选、扫描计划与 500 行风控复核基准；空/畸形报告降级、输入只读、防重入、网络异常恢复、超限拒绝、并发隔离、配置校验、OCR 忙碌时 503 与槽位释放 | `qa/tests/performance-reliability.test.mjs`、`qa/python/test_risk_quality.py` |
| 4 | 安全测试 | `security` | 本机监听、异常细节不泄露、数据库 TLS、无硬编码密码、Spring Security 默认拒绝、票据不泄露令牌、办公室账号与维修人员隔离、最小权限工作流、凭据模式扫描、敏感文件忽略 | `qa/tests/security.test.mjs`、`apps/api/src/test/.../OfficeSecurityQaTest.java` |
| 5 | 自动化测试 | `test-automation` | 统一编排器、九域顺序与文件映射自检、依赖发现、`--list`/`--domain` CLI、测试文件规范、既有 JUnit/Node/Python 资产被 CI 命令覆盖 | `qa/tests/test-automation.test.mjs`、`qa/run-all.mjs` |
| 6 | 兼容性与专项测试 | `compatibility-specialized` | Node 22/24（Web）、Node 24（小程序）、Java 25、Python 3.13 兼容矩阵；锁文件与包清单同步、移动端 viewport、UTF-8 严格解码；Web 无障碍专项（中文 lang、alt、非正数 tabindex、按钮可访问名称） | `qa/tests/compatibility-specialized.test.mjs`、CI 兼容矩阵 |
| 7 | 数据与数据库测试 | `data-database` | 迁移编号连续、命名与 `application-local.yml` 一致；表数量基线与名称唯一、每表主键、InnoDB；外键引用目标存在且数量基线；禁止破坏性 DDL/LOAD DATA/OUTFILE/DUMPFILE，`INSERT ... SELECT` 必须带 WHERE 与非字面量约束 | `qa/tests/data-database.test.mjs` |
| 8 | DevOps 与持续测试 | `continuous-testing` | push/PR/手动触发、只读令牌、并发取消、QA matrix 与九域逐项一致、全部测试入口接入；`quality-gate` 无论上游成败都运行并聚合 `backend/web/miniapp/services/qa/sources`；依赖快照摘要、锁文件、action 固定版本、README 本地链接、测试左移 | `qa/tests/continuous-testing.test.mjs`、`.github/workflows/ci.yml` |
| 9 | AI 与智能化测试 | `ai-testing` | OCR 与本地合同规则 Agent 的本地确定性黄金集；OCR 合法双行/闭区间置信度与非法结构、布尔分数、越界、空多边形、超长、缺字段的失败关闭；合同高风险/公平/学校为乙方/稀疏/低置信度/提示注入六类结论；无外部模型调用、人工复核优先、提示注入不成为指令 | `qa/ai/ocr-golden.json`、`qa/ai/contract-golden.json`、`qa/python/test_ai_evaluation.py`、`qa/tests/ai-testing.test.mjs` |

## AI 与智能化测试说明

- 黄金集位于 `qa/ai/ocr-golden.json` 与 `qa/ai/contract-golden.json`，固定 `schema: qa-ai-golden-v1`、`fixture_version: 1`、`mode: local-deterministic`。OCR 规范 v1 共 9 个样例（2 个合法、7 个拒绝）；合同规则 Agent 共 6 个样例（涵盖高风险、公平否定条款、学校为乙方、稀疏输入、低置信度与提示注入）。
- `qa/python/test_ai_evaluation.py` 真正调用 `services.paddle_ocr.engine.normalize_result` 和 `services.risk.contract_agent.analyze` 比对黄金输出；`qa/tests/ai-testing.test.mjs` 校验样例结构、覆盖、安全边界声明与源码不引入外部模型/网络依赖。
- 当前 AI 测试是**本地确定性**评测：未调用外部大模型，合同结论来自只读本地规则初筛并始终提示人工复核，不是对真实 LLM 创造性、事实正确性或长上下文能力的评测；外部 LLM/RAG/Agent 评测、AI 自动生成用例/定位缺陷/自愈自动化的接入仍属后续扩展。

## 本地运行

需要 Node.js 22.12+ 或 24（与 CI 一致）。QA Node 测试直接导入共享 TypeScript 逻辑和测试夹具，不需要安装 npm 依赖。

```powershell
# 列出九域及对应文件
node --experimental-strip-types qa/run-all.mjs --list

# 按领域单独运行（CI 即按此方式拆分为九个独立矩阵任务）
node --experimental-strip-types qa/run-all.mjs --domain functional
node --experimental-strip-types qa/run-all.mjs --domain api-integration
node --experimental-strip-types qa/run-all.mjs --domain performance-reliability
node --experimental-strip-types qa/run-all.mjs --domain security
node --experimental-strip-types qa/run-all.mjs --domain test-automation
node --experimental-strip-types qa/run-all.mjs --domain compatibility-specialized
node --experimental-strip-types qa/run-all.mjs --domain data-database
node --experimental-strip-types qa/run-all.mjs --domain continuous-testing
node --experimental-strip-types qa/run-all.mjs --domain ai-testing
```

```powershell
# Python 风控、OCR 边界、接口集成与 AI 黄金集评测（含 qa/python）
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
- **Python services**：安装风控开发依赖（含 Pillow 用于 OCR 假引擎测试），运行风控、OCR、QA Python 测试；其中 `qa/python/test_api_integration.py` 执行真实 FastAPI 应用的内存接口集成测试，`qa/python/test_ai_evaluation.py` 执行 AI 黄金集评测。
- **QA matrix**：九个领域各自独立运行，单个领域失败不遮蔽其他领域结果；`ai-testing` 的 Node 任务执行黄金集结构与源码安全边界检查。
- **Dependency source check**：运行 `python scripts/check-sources.py` 校验依赖源码快照。
- **quality-gate**：`if: always()` 聚合 `backend`、`web`、`miniapp`、`services`、`qa`、`sources` 六个上游任务结果，只有全部为 `success` 才通过。它保证 Python 侧真正执行黄金集评测与接口集成测试，不会因某个矩阵任务失败而被跳过。

## 边界与限制

本项目在无部署环境、无密钥、无外网的条件下运行，能力边界如下：

- **未调用外部大模型**：AI 测试只覆盖本地 OCR 证据规范化与本地合同规则 Agent；不访问真实模型服务，也不评测云端 LLM/RAG/Agent 的生成质量、幻觉率或延迟。
- **没有真实压测**：性能测试为单机确定性基准、重复性和宽松时间预算，不代表高并发生产容量、长稳或负载/压力测试结论。
- **没有渗透测试**：安全测试是静态配置、源码约束、最小权限与自动化用例，不替代授权渗透测试、漏洞扫描或合规审计。
- **没有真实 MySQL**：数据与数据库测试对迁移 SQL 做静态结构和规则检查，不连接真实 MySQL 实例，也不执行迁移、备份恢复、事务隔离或真实查询计划验证。
- **没有真实浏览器 E2E**：Web 测试以 Node 纯函数/共享模块单测和静态无障碍检查为主，不启动浏览器，不覆盖真实点击流、跨浏览器渲染或移动端真机兼容。
- **不启动真实后端、微信、对象存储或 OCR 模型**：所有接口集成测试使用 FastAPI 内存传输与测试替身引擎，黄金集为合成文本；真实外部服务连通性需在部署/预发环境另行验收。

## 维护约定

- 任何依赖源码快照的**有意**更新，必须同步更新 `vendor/sources.json` / `vendor/wxjava/sources.json` 的计数与摘要，避免校验脚本与 CI 漂移。
- 新增限流、白名单或公开端点时，必须同时更新 OpenAPI 与 `OfficeSecurity`；契约测试会拦截不一致。
- 新增数据库迁移文件时，必须同时加入 `application-local.yml` 的 `schema-locations`；数据与数据库测试会拦截漏配、编号断档、重复表名与悬空外键。
- 新增/修改 QA 测试文件时，同步更新 `qa/domains.mjs` 映射、CI matrix、本说明以及 `qa/tests/test-automation.test.mjs` 的基线；九域顺序以 `qa/domains.mjs` 为准。
- 修改 AI 黄金集时，必须同步复核 `qa/ai/*.json`、`qa/python/test_ai_evaluation.py`、`qa/tests/ai-testing.test.mjs` 的样例 ID、数量基线与安全边界说明；注入样例只用于验证"不作为指令执行"，不得加入真实密钥、真实合同或个人隐私。
