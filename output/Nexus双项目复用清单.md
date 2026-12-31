# 校园智慧办公 · 两个 Nexus 项目复用清单

> **交付复核 · 2026-12-31**　历史复用候选与实际纳入的文件分开核对。已引入的来源和授权见[复用来源](../vendor/nexus/README.md)，当前学校与公司的模型边界见[建议接口](../contracts/ai-gateway.md)。

建议保留现有 Java 审批、权限和 MySQL 归档。下一轮先提取材料判断和测试用例，台账与通知复用已有规则和接口思路。合同风控沿用已准备的 Python 组件，增加证据校验、按页分段和脱敏。未复制新业务源码，未修改源项目或访问线上服务。

[按模块检索的源码索引](nexus-reuse-index.json)记录 22 个候选文件的相对路径、函数、建议首读行号、文件摘要及相关测试。C 表示 [nexus-ai-command](../../nexus-ai-command/)（HEAD `f3ddb525`），K 表示 [nexus-ai-kuaiji](../../nexus-ai-kuaiji/)（HEAD `931b6ae5`）。以下 Python 路径以各自的 `nexus_backend/app/` 为起点。核对以本地工作区文件为准。已存的 [24 个 Nexus 文件](../vendor/nexus/manifest.json) 与 K 当前来源和本地副本逐个 SHA-256 比对一致，含 13 个 OCR 服务文件、11 个参考文件。无需重复复制。

## 1. 最能减少后续开发上下文的读法

| 工作 | 首次只读这些片段 | 整文件输入 | 片段输入 | 减少 |
| --- | --- | ---: | ---: | ---: |
| 材料规则 | K [材料策略](../../nexus-ai-kuaiji/nexus_backend/app/fsc/evidence.py) 265–364；C [表单校验](../../nexus-ai-command/nexus_backend/app/services/form_schema_service.py) 247–382、[条件分支](../../nexus-ai-command/nexus_backend/app/services/approval_chain.py) 1049–1107 | 17,961 | 2,332 | 87.0% |
| Excel 台账 | K [XLSX](../../nexus-ai-kuaiji/nexus_backend/app/reports/xlsx.py) 46–108、370–400、518–551；C [数据导出](../../nexus-ai-command/nexus_backend/app/services/data_export_service.py) 686–749 | 11,188 | 1,801 | 83.9% |
| 消息通知 | K [消息可见性](../../nexus-ai-kuaiji/nexus_backend/app/firm_tasks/service.py) 329–364、393–464；C [消息中心](../../nexus-ai-command/nexus_backend/app/services/notification_center_service.py) 40–134、276–314 | 6,519 | 2,131 | 67.3% |
| 三项合计 | 共 7 个文件 | **35,668** | **6,264** | **82.4%** |

以上是本机离线 `cl100k_base` 对候选源码的分词计数，统一换行后逐段计算。可少读 29,404 个参考输入 token。实际模型分词、缓存、指令、校园源码、依赖追踪、测试和生成代码都会影响总账单。这里没有估算总费用降幅。

后续每次只查索引中对应的 `area`。先核对源文件 SHA-256，再按 `readLines` 取片段。行号从 1 开始且含首尾。若文件有变，按 `symbols` 重新定位。落地时用本机文件复制或提取保留原代码，只让模型生成适配、差异及测试。行号范围用于定位，不能假定它已包含全部依赖。

## 2. 先做报账业务

### 材料规则

- **K 的 `evaluate` 是主参考。** 已覆盖操作、业务类别、最低金额分、缺件、未核验、过期和获批例外。取判定顺序和失败原因。账套授权、原系统例外放行及会计表结构留在原项目。最低金额并不能直接表达学校的每个上界和临界值。
- **C 补充声明式字段和条件。** 参考 `validate_form_data` 的必填、类型、文件数和后缀检查，保留校园后端现有的内容校验。`evaluate_condition` 会将金额转成浮点数并对缺值使用 0。校园继续使用正整数分，缺失、重叠和分档不明确时要求核实。
- **落点**　[MaterialPolicy.java](../apps/api/src/main/java/cn/campus/office/reimbursement/MaterialPolicy.java) 统一预检和提交时的判定。[ClaimsApi.java](../apps/api/src/main/java/cn/campus/office/platform/ClaimsApi.java) 当前仍按试点版本 1、通用凭证 `voucher` 提交，扩展时绑定真实材料类别、版本和每类所需份数。保留 [Routing.java](../apps/api/src/main/java/cn/campus/office/platform/Routing.java) 的四人分派。C 的 `approval_chain.py` 第 1007 行有缺少链 ID 时标记通过的逻辑，不能移入校园审批。
- **验证**　参考 K [材料策略测试](../../nexus-ai-kuaiji/nexus_backend/tests/test_fsc05_evidence.py) 与 C [条件测试](../../nexus-ai-command/nexus_backend/tests/integration/test_approval_chain.py)。校方尚未确认 A/B/C 版、会议纪要和 1 万、10 万元边界。新增预检与提交一致性、规则换版、跨档重提和无岗阻断用例。

### 台账导出

- **首选在现有 Java 服务生成 XLSX。** 在 [ClaimAccess.java](../apps/api/src/main/java/cn/campus/office/platform/ClaimAccess.java) 的归档范围上叠加导出权限与审计。可参考本项目已下载的 [芋道 ExcelUtils](../vendor/ruoyi-vue-pro/yudao-framework/yudao-spring-boot-starter-excel/src/main/java/cn/iocoder/yudao/framework/excel/core/util/ExcelUtils.java) 第 64、88 行。需引入选定写表库，当前未启用芋道导出模块。审批记录多行时仍按归档单号汇总一次。
- **K 适合提取写表工具和断言。** `_Sheet`、`_cell_xml`、`_money` 区分文本和整数分金额，ZIP 生成使用固定时间。实测第五列已写入但工作表范围仍为 A 到 D。原 `_rows` 在第 289 行引入 `.profit_basis`，另含财务报表标题和作者信息，复制整个文件不能直接得到校园台账。
- **C 适合借用表头、冻结首行、列宽处理。** `_generate_xlsx` 需要 openpyxl，所属服务导入 Supabase；直接写单元格时需显式指定用户文本类型。若以后已有校内 Python 报表进程，可再选择一种 Python 实现。当前为单张台账引入额外服务会多传一份财务数据。
- **验证**　参考 K [报表测试](../../nexus-ai-kuaiji/nexus_backend/tests/test_p0_03_report_export.py) 和 [导出权限测试](../../nexus-ai-kuaiji/nexus_backend/tests/test_r05_report_export_permissions.py)。用现有 128.50 元、两版、六条决定的归档样例验证金额只汇总一次。金额为数值，单号、意见和公式样式的用户输入为文本。

### 站内消息与微信

- **C 提供消息模型，K 补跳转时重新鉴权。** C 的 `create_notification`、`notify_users` 和已读接口依赖 Supabase，部分查询按用户过滤。K 的 `message_target` 会再次检查原事项。校园中让审批事务写入待发事件，用学校、版本、节点、事件与接收人防重。待审、退回、归档三类消息均按接收人过滤，点开时重用当前单据权限。
- C 的 [企业微信应用客户端](../../nexus-ai-command/nexus_backend/app/services/im_platform/wecom_client.py) 207、234 行和 [群机器人](../../nexus-ai-command/nexus_backend/app/services/notification_adapters/wecom_adapter.py) 62 行属于企业微信。两项目受查代码中未找到可直接接入的小程序订阅消息发送实现。普通微信另用已有 [WxJava 资源](../vendor/wxjava/sources.json)，单独处理身份绑定、授权、模板和发送结果。推送失败不改变已提交的审批决定。
- **验证**　K [通知点击与撤权](../../nexus-ai-kuaiji/nexus_backend/tests/test_ux06_material_notifications.py)、C [组织与用户隔离](../../nexus-ai-command/src/__tests__/hooks/useNotificationsScope.test.tsx)。覆盖重复投递、过时消息、新版本替代旧版、角色变化和账户停用。

## 3. 适合按文件复用的独立工具

| 候选 | 复用方式与限制 |
| --- | --- |
| C [core/pii_redactor.py](../../nexus-ai-command/nexus_backend/app/core/pii_redactor.py) | 标准库。优先使用 `redact_text`、`redact_value` 处理日志副本，勿覆盖合同原文或直接拿脱敏后的偏移画框。避开可能原地改写消息的回退分支。 |
| K [security/redaction.py](../../nexus-ai-kuaiji/nexus_backend/app/security/redaction.py) | 标准库。适合结构化字段脱敏，需增加校园字段映射。合成测试中 `phone` 被处理，中文键“手机号”原样保留。一般日志与结构化字段分场景选用。 |
| K [src/scoped-read.ts](../../nexus-ai-kuaiji/src/scoped-read.ts) | 47 行独立 TypeScript。可用于 Vue 切换合同附件或风险预览，阻止旧请求覆盖新选择。已验证过期响应和迟到取消。现有审批详情已有请求序号，无须专门重构。 |
| K [src/firm-csv.ts](../../nexus-ai-kuaiji/src/firm-csv.ts) | 4 行 `csvCell`，可用于以后 CSV 导出的文本列。已验证逗号、引号和等号开头文本。XLSX 仍须使用写表库对应的数据类型。 |

两套前端均使用 React，校园端使用 Vue 和 uni-app。只取无 React 依赖的函数与测试场景。K 的 [金额工具](../../nexus-ai-kuaiji/src/money.ts) 使用 BigInt 且允许的最大分值不同，校园现有金额转换不必替换。

## 4. AI 合同风控如何省模型输入

1. **先复用已保存的 OCR 与文档处理。** K 的 `documents.py` 单次上限 6 页。C [located_parser](../../nexus-ai-command/nexus_backend/app/services/etl/located_parser.py) 可借页码与字符区间映射，但限制 800,000 字节、100 页，忽略空文本页，没有 OCR 坐标。长合同分批后保留全局页码和未识别页清单。
2. **保留来源再筛选。** C [structural_chunks](../../nexus-ai-command/nexus_backend/app/services/knowledge_structure.py) 134–217 行需补“第×条”识别和页码映射。[select_evidence](../../nexus-ai-command/nexus_backend/app/services/evidence_selection.py) 依赖带 `model_copy` 的记录对象，可优先覆盖主题并控制片段数和字符数。合成测试中第 1、2 页同文条款合成一条，两个主题保留但第 2 页引用消失。用于合同时，文本可去重，出处必须一对多保留。未完整覆盖全文时不可据此判定条款缺失。
3. **核实字段与引文。** K [fact_validation.py](../../nexus-ai-kuaiji/nexus_backend/app/intelligence/fact_validation.py) 只有标准库依赖。以 `require_verified=True` 测试，一致的 12,850 分通过，相差 1 分、旧版本、跨范围、缺证据和纯推断均被拒绝。需把 company/book 映射改为学校、报账修订、附件版本与证据编号。保留 [校园引文校验](../services/risk/app.py) 的页内唯一匹配，另做原图坐标复核。字段相等无法证明法律判断正确。
4. **重复材料减少重算。** 借用 K [cache.py](../../nexus-ai-kuaiji/nexus_backend/app/intelligence/cache.py) 的配置版本思路。识别缓存按学校、文件摘要、解析器和 OCR 版本区分；审查结果另绑定材料组合、规则、提示词和模型版本。只在当前权限与证据版本重新核实后复用。旧项目数据库访问代码不接入校园库。
5. **不启用整套通用 Agent。** C [合同分析工具](../../nexus-ai-command/nexus_backend/app/tools/contract_tools.py) 通过 ID 获取的是合同元数据，传入正文后调用模型并返回自由文本。可参考第 105–109 行分类，六类校园风险、跨页关系、原文框选和人工复核需另做。K [EvidenceViewer.tsx](../../nexus-ai-kuaiji/src/EvidenceViewer.tsx) 可借鉴按附件跳页与摘录展示。当前界面没有提供所需的四角坐标绘制。

## 核对范围

对两个本机目录做了静态依赖检查，另使用合成数据在内存验证部分 Python 和 TypeScript 函数。未执行两个项目的整套测试，未调用外部模型或真实微信，没有实际模型费节省数据。未在两个仓库根目录看到整体 LICENSE 文件，按自有内部代码评估，对外交付前需核对第三方授权。
