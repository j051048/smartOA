# 校园智慧办公 · 质量保障（QA）

本目录提供跨 Web、微信小程序、Java API、Python 服务的可重复自动化质量测试。CI 配置位于 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)，在 `push`、`pull_request` 和 `workflow_dispatch` 时运行，仓库令牌只读，不依赖部署环境或任何密钥。

## 九大领域

| # | 领域 | 守护内容 | 入口 |
|---|------|----------|------|
| 1 | 功能 | 通知、预算编制、审批代理、报账草稿、共享进度映射的完整业务链路 | `qa/tests/functional.test.mjs`、后端 JUnit、Web/小程序单元测试 |
| 2 | 边界 | 随机分金额往返、额度舍入、预警线、扫描回填金额/页码/重复字段/合并长度等边界 | `qa/tests/boundary.test.mjs`、`qa/python/test_risk_quality.py` |
| 3 | 契约 | OpenAPI 3.1 结构、operationId 唯一、2xx/标签、参数与 `$ref` 可解析、`security:[]` 与服务端白名单一致 | `qa/tests/contract.test.mjs` |
| 4 | 安全 | 仅本机监听、异常细节不泄露、数据库 TLS、无硬编码密码、Spring Security 默认拒绝、最小权限工作流、凭据模式扫描、敏感文件忽略 | `qa/tests/security.test.mjs`、`apps/api/src/test/.../OfficeSecurityQaTest.java` |
| 5 | 性能 | 金额解析、预算计算、5000 人通知筛选、扫描计划生成与 500 行风控复核在宽松预算内且可重复 | `qa/tests/performance.test.mjs`、`qa/python/test_risk_quality.py` |
| 6 | 兼容 | Node 22/24 单元测试与 Web 生产构建、锁文件与包清单同步、移动端 viewport、UTF-8 严格解码 | `qa/tests/compatibility.test.mjs`、CI 的 Web 矩阵 |
| 7 | 韧性 | 空/畸形报告降级、输入只读、请求期间防重入、网络异常恢复、超限请求、并发隔离与畸形配置拒绝 | `qa/tests/resilience.test.mjs`、`qa/python/test_risk_quality.py` |
| 8 | 无障碍 | 中文 lang、viewport、图片 alt、非正数 tabindex、按钮可访问名称 | `qa/tests/accessibility.test.mjs` |
| 9 | 集成回归 | 依赖源码树校验和、数据库迁移连续并与配置一致、README 本地链接、CI 覆盖全部测试入口、文档齐全 | `qa/tests/integration.test.mjs`、`python scripts/check-sources.py` |

## 本地运行

需要 Node.js 22.12+ 或 24（与 CI 一致）。

```powershell
# 九域 Node 测试（无需安装 npm 依赖，直接导入共享 TypeScript 逻辑）
node --experimental-strip-types --test qa/tests/functional.test.mjs
node --experimental-strip-types --test qa/tests/boundary.test.mjs
node --experimental-strip-types --test qa/tests/contract.test.mjs
node --experimental-strip-types --test qa/tests/security.test.mjs
node --experimental-strip-types --test qa/tests/performance.test.mjs
node --experimental-strip-types --test qa/tests/compatibility.test.mjs
node --experimental-strip-types --test qa/tests/resilience.test.mjs
node --experimental-strip-types --test qa/tests/accessibility.test.mjs
node --experimental-strip-types --test qa/tests/integration.test.mjs
```

```powershell
# Python 风控与 OCR 边界测试（含本目录 qa/python）
python -m pip install -r services/risk/requirements-dev.txt
python -m pytest -q services/risk/tests services/paddle_ocr/tests qa/python
```

```powershell
# 完整构建与既有测试
scripts/build.ps1
```

## CI 任务

- **API · Java 25 / Maven**：运行全部 JUnit（含安全票据不泄露令牌、办公室账号与维修人员隔离测试）。
- **Web · Node 22 / 24**：`npm ci`、单元测试、类型检查与 Vite 生产构建。
- **Miniapp · Node 24**：`npm ci`、单元测试、类型检查、微信小程序与 H5 构建。
- **Python services**：安装风控开发依赖（含 Pillow 用于 OCR 假引擎测试），运行风控、OCR、QA Python 测试。
- **QA matrix**：九个领域各自独立运行，单个领域失败不遮蔽其他领域结果。
- **Dependency source check**：运行 `python scripts/check-sources.py` 校验依赖源码快照。

## 维护约定

- 任何依赖源码快照的**有意**更新，必须同步更新 `vendor/sources.json` / `vendor/wxjava/sources.json` 的计数与摘要，避免校验脚本与 CI 漂移。
- 新增限流、白名单或公开端点时，必须同时更新 OpenAPI 与 `OfficeSecurity`；契约测试会拦截不一致。
- 新增数据库迁移文件时，必须同时加入 `application-local.yml` 的 `schema-locations`；集成测试会拦截漏配与编号断档。
- 测试不连接真实数据库、微信、对象存储或模型服务，也不启动真实后端；所有断言基于纯函数、静态契约或本地假引擎。
