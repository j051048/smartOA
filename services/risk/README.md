# 校园风险复核服务

四场景试跑用两张合成发票和一份正常签收单核对 169.50 元。差异签收样本仅做独立预审，不和正常签收一起提交。识别及模型建议的验收边界见[试跑记录](../../output/公司网关Coolify/验收记录.md)。

[联合审核](../../contracts/joint-review.md)使用 [joint_fields.py](joint_fields.py)按五类材料的标题与标签提取有来源的字段。[finance_pair.py](finance_pair.py)与合同子进程的 joint_policy 模式从原识别页行补充联合数据。补充提取失败时保留专审结果，[joint_worker.py](joint_worker.py)单独执行补录。原件摘要、引文、置信度和定位框均需校验。

报账财务复核由 Java 校验权限和原件摘要，异步启动本机 [OCR 子进程](OCR.md)，提取每份材料的原文与明细，再按报账规则计算风险并比对其他单据。原件不会发往外部模型或通过公开 HTTP 接口传输。参见[前后端契约](../../contracts/finance-review.md)。识别结果是辅助提示，所有审批仍由人工确认。

合同通过[单独的本机子进程](contract_worker.py)读取原件，Java 按单据版本派发任务。[合同 Agent](contract_agent.py)从校方视角逐项检查中文条款。[精简运行时](contract_runtime.py)移植了 nexus-ai-command 的证据去重与排序、nexus-ai-kuaiji 的工具选择与结果校验，源文件位置和版本摘要见函数注释。此处只调度六个只读规则函数，保留同一引文的各处页码和行号，缺失条款也须返回待核对。每条引文、置信度和坐标逐行回查后才可展示。此子进程只运行本地规则。学校的模型辅助另经[公司网关](../../contracts/company-ai-gateway.md)按需启用，始终由人工审批。详见[合同接口](../../contracts/contract-review.md)。

独立的本地 FastAPI 服务继续执行两项试算。签收单根据传入单价逐行预警，合同根据传入的页码和原文核对引文。两个试算入口均不访问网络、模型、数据库或文件存储。`/health` 中的 `model_configured` 仅指 FastAPI 服务自身。真实 OCR 的离线自检见上方链接。

## 快速运行

以下命令用于本机接口联调与轻量测试。开发依赖不含完整 PaddlePaddle 推理环境。学校容器的依赖安装、模型与字体随 [API 镜像](../../contracts/linux-ocr-image.md)交付，Windows 真实识别请按[本地 OCR 自检](OCR.md)准备。

使用 Python 3.11 或以上版本，在仓库根目录执行以下 PowerShell 命令。主应用与本服务使用独立的依赖环境。纯运行可将 `requirements-dev.txt` 换为 `requirements.txt`。

```powershell
python -m venv services/risk/.venv
services/risk/.venv/Scripts/python.exe -m pip install -r services/risk/requirements-dev.txt
services/risk/.venv/Scripts/python.exe -B -m pytest -q -p no:cacheprovider services/risk/tests services/paddle_ocr/tests
services/risk/.venv/Scripts/python.exe -B -m uvicorn services.risk.app:app --host 127.0.0.1 --port 8010 --no-access-log
```

已安装依赖时可直接运行 `python -B -m uvicorn services.risk.app:app --host 127.0.0.1 --port 8010 --no-access-log`。本地接口文档见 [Swagger UI](http://127.0.0.1:8010/docs) 和 [OpenAPI](http://127.0.0.1:8010/openapi.json)。服务自身不带鉴权，仅限回环联调和合成输入。投入真实业务前需配置内部身份校验、数据范围控制和复核审计。

## 接口约定

`GET /health` 返回 `{"status":"ok","mode":"manual_review","model_configured":false}`，仅代表本地规则服务可用。

`POST /v1/review` 要求 `application/json`、明确的 Content-Length 且不超过 512 KiB。根据 `kind` 选择以下一种请求。

**签收单**使用整数分。行 ID 在同一次请求内唯一。独立接口 `/v1/review` 默认按单价判断，等于或超过 100000 分即预警。环境变量 `RISK_RECEIPT_LIMIT_CENTS` 仅调整该独立接口。Web 试算由 Java 获取生效风控版本，通过内部 `/v1/receipt-preview` 传入模拟单价与阈值，不修改环境或历史规则。真实报账根据提交时绑定的[风控版本](../../contracts/risk-center.md)在 Java 计算单价预警。

```json
{
  "kind": "receipt",
  "rows": [
    {"id": "r1", "unit_price_cents": 99999},
    {"id": "r2", "unit_price_cents": 100000}
  ]
}
```

上例返回

```json
{
  "kind": "receipt",
  "status": "warning",
  "requires_manual_review": true,
  "findings": [{"code": "unit_price_at_or_above_limit", "row_id": "r2"}],
  "threshold_cents": 100000
}
```

每次最多 500 行。空清单或缺单价会在 `findings` 中标明。低于阈值也保留 `manual_review`，因为此接口无法判定漏行、错列及原件可信度。

**合同**每次最多 30 页和 100 条候选引文，每页最多 30000 字符，每条引文最多 1000 字符。页码为原文页码，从 1 开始。

```json
{
  "kind": "contract",
  "pages": [{"page": 1, "text": "验收合格后付款。"}],
  "quotes": [{"page": 1, "quote": "验收合格后付款"}]
}
```

试算仅统计在指定页唯一出现的引文，返回 `matched_quotes`。缺页、未找到、重复或未提供引文会产生复核提示，`quote_index` 从 0 开始。核对成功也不表示合同安全。业务中的全文提取和六项检查走上述子进程。

非 JSON、无长度、超限和输入结构无效分别返回 HTTP 415、411、413、422。响应不回显合同原文。生产接入时由主系统对合同和签收单分别派发任务，并在超时、失败、附件替换时保留独立的人工复核入口。不得将请求成功或空 `findings` 当作审批通过。
