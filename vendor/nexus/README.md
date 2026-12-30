# Nexus 代码复用清单

RC3 在本仓库修正了 `app.py` 的取消处理与原生预测器并发保护，并更新 `tests/test_service.py`。这两个文件的 `upstream` 字段保留原始快照的大小和摘要，构建仍逐字节验证校园版的全部文件。
来源为当前项目同级目录 `../nexus-ai-kuaiji` 的工作区快照。按文件白名单复制，未修改来源项目。每个文件的原路径、当前路径、字节数和 SHA-256 见 [manifest.json](manifest.json)。不依赖原目录即可在项目根目录运行 `python -B vendor/nexus/verify.py` 校验 24 个文件。清单用于核对本地副本是否改变，不代表签名或许可证授权。

## 可分离使用的服务

[独立 PaddleOCR 服务](../../services/paddle_ocr/) 共 13 个原始文件，包含代码、依赖、镜像构建文件、模型指纹、测试和许可说明。单独部署，风险复核服务默认不会调用它。原项目的环境配置、凭据、模型权重、运行日志、财务原件及数据库均未引入。公开模型单独从官方获取，见[校园模型准备](../../services/paddle_ocr/校园模型准备.md)。测试中的固定字符串仅用于合成请求。

PaddleOCR 上游及改编说明见 [NOTICE](../../services/paddle_ocr/licenses/PaddleOCR-NOTICE)，许可证见 [Apache-2.0](../../services/paddle_ocr/licenses/PaddleOCR-LICENSE)。原始 `engine.py` 注释仍指向原项目的第三方目录，此处以随服务保存的两个文件为准。该授权范围不能推定到全部 Nexus 自有代码。原项目根目录未发现整体开源许可证，本项目将 Nexus 自有部分视为内部复用资料。对外分发前需确认权属、依赖及所选模型的许可。

## 只读参考资料

[参考目录](reference/) 保留 11 份文件的原始字节，仅在原文件名后追加 `.txt`，防止自动导入和测试收集。原项目的账套、权限和数据访问依赖未复制。校园服务不加载这些文件。

| 原项目模块 | 可借鉴内容 | 校园场景仍需补齐 |
| --- | --- | --- |
| `nexus_backend/app/intelligence/documents.py` | 图像约束、PDFium 分页转图、提取原生文字 | 当前限 20 MiB、6 页。长合同须拆批并保留全局页码和渲染比例 |
| 同目录 `ocr.py` | 独立 OCR 块、引用匹配、置信度、原文件和主体绑定 | 原生 PDF 快路没有文本框。需要提取字符坐标或为相关页再跑 OCR，补学校和附件版本授权 |
| 同目录 `models.py`、`checks.py` | 严格字段、原文核对、按分校验与金额勾稽 | 发票总额和税额不能替代签收单的数量、单价、行金额。需实现表格解析和漏行检测 |
| [模型调用层](reference/nexus_backend/app/intelligence/provider.py.txt) | 限时、用量控制、结构化输出与响应校验 | 抽离会计配置，按校园场景定义六类条款的返回结构和证据要求 |
| [Agent 数据结构](reference/nexus_backend/app/agent_runtime/contracts.py.txt) 和 [规划器](reference/nexus_backend/app/agent_runtime/planner.py.txt) | 候选动作由服务端限定，结果可移交人工，证据具备作用范围和版本 | 用学校、用户、单据修订和附件版本替换账套、期间等标识。模型仅能读取已授权内容，无任何审批动作 |
| `nexus_backend/tests/test_paddle_evidence_restoration.py`、`test_paddle_saved_evidence_version.py` | 模拟传输、异常降级、旧结果和篡改校验案例 | 依赖原工程测试夹具。不能用这些模拟用例推算识别精度 |
| `scripts/evaluate_ocr_fields.py`、`nexus_backend/tests/test_ocr_field_evaluation.py` | 字段正确率、静默错误、复核耗时、P95 和费用分布 | 新增校方脱敏样本、超标漏报率、错列率和框选位置验收 |

若要改造参考代码，先在独立的校园模块建立接口和测试，保留这里的快照用于比对。用校方授权的脱敏文档实测后，再决定是否启用真实模型。
