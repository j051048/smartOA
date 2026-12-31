# 学校数据库迁移

迁移命令面向 MySQL 8.4 的单校专库。Windows 与 Linux 容器共用 [同一个入口](../scripts/school-migrate.mjs) 和 [原有 SQL](../infra/mysql/init)。入口仅执行已打包的版本，建库、建校、业务账号创建和恢复由各自的工具完成。开发演示与试点数据库继续使用各自的流程。

**旧补丁预检。** 本机实测 MySQL 8.4.7 无法解析 005 的 `manual BOOLEAN NOT NULL`，8.4.13 可以通过。只要待执行清单含 005，迁移工具先用 PREPARE 检查语法，不执行建表。若提示 `MySQL parser incompatible with migration 005`，保留历史脚本和校验值，先核验完整备份和停机冷副本，再升至已验证的 8.4 补丁。若此前已留下 running 状态，按中断恢复流程处理。详见[跨版本演练](linux-release-lab.md)。

## 048 归档付款与出纳分派

[048 迁移](../infra/mysql/init/048_payment_policy.sql)增加学校付款配置版本和归档分派记录两张只追加表，当前 146 张业务表、8 个视图、1364 个业务列，另有历史表。升级不自动派付旧档。原有严格流程继续有效。经学校确认后，超级管理员可按[付款与入账](payments.md)指定默认出纳并启用简易模式。切换只影响新归档单，已有付款批次保持原流程。

在维护窗口停写备份，由迁移账号执行下文的 `plan/apply/check`，执行 `regrant`、`audit` 后再启用新版 API、Web 和小程序。请一并更新备份工具，校验分派记录、原审批签署和付款批次的一致性。回退时恢复升级前备份及匹配的应用版本，先核对停写点之后的银行实际流水，避免重复付款。

## 047 商业授权和月结

[047 迁移](../infra/mysql/init/047_commercial.sql)增加充值订单、审批、签名授权与月结快照四张表。不转换历史试算或个人额度。旧库先停写备份，已跟踪的 046 库直接执行下文的 `plan/apply/check`，无历史库仅在核实原版本后指定匹配基线。升级后执行 `regrant` 和 `audit`，业务账号对四张表只有读取和追加权限，备份账号只读。恢复后按[独立对账手册](statement.md)复核校外保管的原件及摘要。

使用 `pwsh -NoProfile -File scripts/school-migrate.test.ps1 -PointsOnly` 检查 045、046、047 升级和 048 首次登记。完整流程含[学校授权导入](commercial.md)、追加审批、月结冻结、备份及恢复，使用 `pwsh -NoProfile -File scripts/school-check.ps1 -Operations -OnboardingUI` 在隔离实例复验。

## 运行前

1. 核对学校、主机、端口及镜像版本。空库由 DBA 建立，库名为 `campus_` 加校码，使用 `utf8mb4` 与 `utf8mb4_0900_ai_ci`。旧库先停写，核对[备份及隔离恢复](school-operations.md)和原版本记录。033 涉及财务交接视图，034 会修改预约状态、事件与索引，035 新建智能审核建议队列表，036 增加供应商配置版本、调用流水及审核评价表，037 新增纠错样本、评测任务和调用费用关联表，038 新增审批规则和报账流程快照，扩展分派、签署记录主键和可归档层级，039 新增付款及记账相关表，040 新增全校必经岗位版本表及报账路线的要求版本列，041 新增归档证据版本、清单与分件，042 新增请假校历、额度、证明和分级审批，043 新增通知与会议附件、纪要、任务、办理事件和微信督办类型，044 新增采购发票分摊、红冲与物资库存台账，045 新增差旅、借款及其记账表，046 新增学校积分试算版本和用量事件，047 增加商业授权及月结，048 增加付款设置及分派记录。请预留维护时间。迁移时暂停定时备份，避免跨 DDL 快照。
2. 使用独立迁移账号，限定本校库与来源主机。已验证权限为 `CREATE, SELECT, INSERT, UPDATE, REFERENCES, CREATE VIEW, DROP, SHOW VIEW, INDEX, ALTER`。授权时核对数据库名中的每个下划线及服务器的授权通配符设置。业务进程只需读取迁移历史，建议将业务表写权限逐表赋予。备份账号只需读和查看视图权限。部分历史视图使用 DEFINER，保留有权读取相关表的定义者账号。可在维护窗口外锁定其登录。
3. 使用 Node.js 22 和 MySQL 官方 8.4 客户端。Windows 默认优先使用项目内的 `.local/mysql-8.4.13.1-winx64/bin/mysql.exe`，Linux 默认从 PATH 找到 `mysql`。也可指定 `CAMPUS_MYSQL_BIN` 为客户端所在绝对目录。运行目录需保留 `scripts` 与 `infra/mysql/init` 相对位置。脚本不依赖 npm 包。

| 环境变量 | 约定 |
| --- | --- |
| `CAMPUS_SCHOOL_CODE` | 3 至 32 位，以小写字母开头，后续限小写字母、数字、下划线。拒绝 office、pilot、campus_pilot。 |
| `CAMPUS_SCHOOL_DB_HOST` | 数据库主机名或 IPv4，省略时为 127.0.0.1。容器内显式填写数据库服务地址。 |
| `CAMPUS_SCHOOL_DB_PORT` | 必填。项目日常、演示与恢复测试端口受保护。13386 仅限回环地址的 schooltest 合成库。 |
| `CAMPUS_SCHOOL_DB_TLS`、`CAMPUS_SCHOOL_DB_CA` | 本机 127.0.0.1 可用 REQUIRED。其他主机须挂载可信 CA 的 PEM 文件并传入客户端可读的绝对路径，使用 VERIFY_IDENTITY，主机名与证书须匹配；缺少 CA 时拒绝信息会给出变量名和容器挂载提示。只传 CA 时自动启用 VERIFY_IDENTITY。旧模板同时保留 CA 与 `CAMPUS_SCHOOL_DB_TLS=REQUIRED` 时，入口、迁移、授权与备份任务按 VERIFY_IDENTITY 运行；入口、迁移、授权及备份入口会输出 deprecated 警告，不降级校验；`DISABLED`、`PREFERRED` 等弱化组合仍拒绝。仅隔离的合成数据验收可显式设置 `CAMPUS_ALLOW_TEST_DB_TLS=1` 在无 CA 时使用 REQUIRED。 |
| `CAMPUS_SCHOOL_MIGRATION_USER`、`CAMPUS_SCHOOL_MIGRATION_PASSWORD` | 专用迁移身份，拒绝 root。仅注入授权与迁移任务，不传给 API 与备份容器。凭据通过环境传给子进程，避免写进命令行、镜像与日志。限制宿主机上查看进程环境的权限。 |

## 新校三账号授权

[授权工具](../scripts/school-grants.mjs)的 `prepare`、`activate` 仅用于新建专库。存量库完成迁移后，用 `regrant --confirm=campus_<校码>` 只补缺失的表级写权限，再用 `audit` 检查权限。发现超额权限时按下面的存量库流程复核。

授权任务需要四组凭据，分别为 `CAMPUS_SCHOOL_DB_ADMIN_USER/PASSWORD`、`CAMPUS_SCHOOL_DB_USER/PASSWORD`、`CAMPUS_SCHOOL_BACKUP_USER/PASSWORD`、`CAMPUS_SCHOOL_MIGRATION_USER/PASSWORD`。斜线表示两项变量，例如 `CAMPUS_SCHOOL_DB_ADMIN_USER` 与 `CAMPUS_SCHOOL_DB_ADMIN_PASSWORD`。管理员应能创建用户、检查授权、读取本库并转授所需权限。三个新账号的口令长度为 16 至 255 个字符，均需独立随机生成，无控制字符。仅授权任务使用管理员凭据。迁移任务只需迁移身份。

`CAMPUS_SCHOOL_DB_ACCOUNT_HOST` 指定 MySQL 账号允许的连接来源，默认 `127.0.0.1`。容器内应填写覆盖授权、迁移、 API 与备份客户端地址的受控网段。源地址不限的 `%` 仅建议用于完全隔离的合成数据演练。数据库服务地址另由 `CAMPUS_SCHOOL_DB_HOST` 指定。

在独立任务中依次执行以下命令，每步成功再继续。

```sh
node scripts/school-grants.mjs prepare
node scripts/school-migrate.mjs apply
node scripts/school-migrate.mjs check
node scripts/school-grants.mjs activate
```

使用 [迁移镜像](../deploy/Dockerfile.migrate) 时，默认入口为 `school-migrate.mjs`，迁移和检查任务传入 `apply` 或 `check` 即可。两个授权任务分别将入口覆盖为 `/usr/local/bin/node`，运行参数为 `/app/scripts/school-grants.mjs prepare` 或 `/app/scripts/school-grants.mjs activate`。

1. `prepare` 检查专库为空，创建三组必须使用 SSL 的账号，仅迁移账号得到建表和视图迁移权限。遇到同名同来源账号会报错。脚本根据 MySQL 的 `partial_revokes` 设置处理库级授权中的所有下划线。
2. 迁移完成后，`activate` 核对版本和空学校状态、应用与备份账号尚未授权、三个账号的登录身份与来源。应用及备份账号均获得本库读取和查看视图权限。应用账号逐表授权并自动复查，备份账号无写权限。两者均不能写入迁移历史。后续版本新增业务表时需逐表核对写权限。
3. 授权成功后执行[首次建校](school-deployment.md)。授权操作已提交的语句不会自动回滚。中断时先核对数据库及各账号的实际授权，禁止在已有账号上直接重放。授权工具不修改已有密码，不删除账号，不支持生产重置。

## 历史记录保护与存量库复查

应用账号可以读和追加 28 张历史表，包括审计日志、审批记录、报账流程快照、必经岗位版本、归档、证据清单与分件、经费流水、移交、票据修正、制度与模型版本、各业务事件、评测费用关联、银行流水号、回单、付款凭证和付款事件。数据库拒绝应用对这些表直接更新或删除。模型回退写入新版本，旧记录保持原值。建议队列、调用计量、评价、评测样本、评测任务、审批规则、付款批次和付款明细 8 张表允许插入和更新，禁止删除。完整名单见授权脚本的 `appendOnly` 与 `noDelete`。此措施限制应用身份，仍须独立控制数据库管理员、迁移账号和备份副本，并做异地留存。

1. DBA 完成备份恢复验证，在维护窗口停止业务写入，核对校码、账号来源、备份和迁移账号。先按下节完成到 048 的迁移并为新增表补齐必要权限。授权工具沿用新校同一组环境变量。迁移账号可锁定，复查只验证应用和备份账号实际匹配的来源。
2. 执行 `node scripts/school-grants.mjs audit`。命令检查结构、校码、历史和实际授权，仅读取数据。发现受保护表超额写权限、缺必要权限或不支持的授权形态时非零退出。核对本校账号的 `SHOW GRANTS`，不要将原始授权记录发往公共日志。
3. 确认为本工具支持的逐表授权且已获授权收窄后，执行 `node scripts/school-grants.mjs harden --confirm=campus_example`，将示例完整库名替换为当前学校专库名。校码不符时拒绝操作。只撤销受保护表多余的应用更新、删除权限，不创建账号、不补权、不修改数据。已执行的授权语句会独立提交。发生中断应先复查，再按剩余权限处理。正常重复执行收窄数为零。
4. 再跑 `audit` 并重新建立业务连接，核对审批、预算流水、审计追加与备份。容器使用 `grants` 任务传递相同操作和参数。不要在新校建库前运行存量复查。

该检查要求标准库级 SELECT、SHOW VIEW 和逐表写权限。角色、强制角色、全库写、跨库、列级、转授权以及非标准备份权限均需 DBA 单独核定。工具遇到这些情况会拒绝自动收窄。存量版若给应用账号整库写权限，需先由 DBA 改成逐表授权。迁移账号本身的权限范围须由 DBA 另行检查。

### 升级后补齐表级写授权（regrant）

存量学校升级增加了新业务表后，应用账号可能仍能登录却无法写入新功能。完成 `plan/apply/check` 后，先备份，再在维护窗口运行：

```sh
node scripts/school-grants.mjs regrant --confirm=campus_example
```

校码必须与专库一致；Compose 在 `grants` 任务中传入 `regrant --confirm=campus_example`，镜像入口覆盖为 `/usr/local/bin/node /app/scripts/school-grants.mjs`。该命令只适用于已存在的标准逐表授权形态：它先核对迁移已完成，仅添加业务表的缺失表级权限，不撤销已有超额权限、不创建账号、不改密码、不执行迁移。授予前会向任务日志逐条打印 `School grants diff: + <GRANT 语句>`，便于核对本次补授的差异；输出不含口令，最终 JSON 仍只汇总 `grantsAdded`。应用账号的库级 `SELECT, SHOW VIEW` 读授权是必需前置，缺失时会拒绝并需 DBA 人工处理；角色、强制角色、列级或跨库授权同样须 DBA 处理。收窄权限继续使用 `harden`。命令可重复执行，已存在的权限不会重发。

启动时 API 若检测到迁移未完成或历史执行中断，会列出待执行/待核实的迁移版本并提示使用当前发布迁移镜像执行 `plan/apply/check`。若提示 TLS 证书链或主机名校验失败，可用 `python3 -B /app/container_api.py config --probe-db` 做无凭据的真实握手预检；预检不验证账号密码或表结构。

## 迁移顺序

校方授权后，按对应情况运行。以下命令在项目根目录下执行，Windows PowerShell 和 Linux 相同。每步检查进程退出码，任一步非零则停止后续发布。

**空库与已纳入历史管理的库**按顺序运行以下三步。若自动化只做上线检查，单独使用最后一条。

```sh
node scripts/school-migrate.mjs plan
node scripts/school-migrate.mjs apply
node scripts/school-migrate.mjs check
```

**从 034 或更早版本升级至 035**。迁移完成后，若原应用账号按表授予写权限，需由 DBA 为本校库的 `campus_ai_advice` 单独补授 `SELECT, INSERT, UPDATE`。核对实际库名、用户名和来源主机，沿用学校既有授权范围。新校由 `school-grants.mjs` 的应用授权阶段覆盖。不要给应用账号开放建表、改表或修改迁移历史的权限。启用前验证[智能审核](ai-gateway.md)的入队、处理和重复读取。

**升级至 036** 时，请核对应用账号在本校库上是否有 `campus_model_policy` 的 SELECT 和 INSERT、`campus_model_call` 以及 `campus_ai_feedback` 的 SELECT、INSERT 和 UPDATE 权限。036 会为 035 已完成且尚无流水的建议补记经核验的历史 Token，用量来源标为 legacy，费用为 0。新校授权脚本已覆盖。先在受控测试环境核对[模型运营](model-center.md)再打开外部请求。

**升级至 037** 时，原有学校的 DBA 需核对应用账号在本校 `campus_quality_sample` 和 `campus_quality_run` 上的 SELECT、INSERT、UPDATE 权限，在 `campus_quality_charge` 上的 SELECT 和 INSERT 权限。费用关联只可新增。新学校的 `activate` 已按上述范围授权。迁移保留既有配置、用量及评价，部署后由超级管理员在模型管理中检查标准样本和评测记录，再决定是否发起计费评测。

**升级至 038** 时，DBA 需核对应用账号对 `campus_flow_rule` 有 SELECT、INSERT、UPDATE 权限，对 `campus_flow_snapshot` 仅有 SELECT、INSERT 权限。已有审批记录仍仅允许读取和追加。新学校由 `activate` 授权。升级会重建审批分派和历史记录的主键，需按表大小预留额外磁盘空间及停写时间。迁移前检查同一学校同一报账版本是否存在同一签署人签署多次的历史异常，发现异常先核实，保留原记录。已有主审和签署记录归入各级的第 0 个签署位，无快照的在途单继续采用原有四级路线。核对新旧单据、代理生效和交接权限后再放行。038 产生的会签、加签或简化流程不适用于旧 API，回退前应停写并按校方批准的恢复方案核对新增业务。

**升级至 [039](../infra/mysql/init/039_finance_payments.sql)** 时，应用在本校 `campus_pay_batch`、`campus_pay_item` 表上需要 SELECT、INSERT、UPDATE，对 `campus_pay_reference`、`campus_pay_receipt`、`campus_pay_voucher`、`campus_pay_event` 仅需 SELECT、INSERT。已有学校由 DBA 补权后执行 `audit`。六张新表初始为空，不会自动登记历史付款或重新扣减预算。启用付款前须逐笔核对已有档案、线下付款与银行回单，防止再次付款。回退到旧版本会失去付款可见性，必须先暂停付款并核准待处理批次、回单和冲正记录。

**没有历史表的老学校库**须先从发布记录确认实际版本。支持 032、033、034、035、036、037、038、039、040、041、042、043、044、045、046、047、048，不能靠尝试不同版本确定基线。以下为已确认的 032 学校。已在 048 的无历史库同样需要首次登记，此时只增加历史记录。

```sh
node scripts/school-migrate.mjs plan --baseline=032
node scripts/school-migrate.mjs apply --baseline=032
node scripts/school-migrate.mjs check
```

- `plan` 和 `check` 不写表。前者列出待执行的文件，后者要求最新版本、完整历史和结构检查全部通过。成功时最后一行是 JSON，包含起始版本、最新版本、本次已执行数量和待执行文件。
- `apply` 为无历史的旧库登记已核对的基线，然后仅执行后面的文件。032 会新增 033、034、035、036、037、038、039、040、041、042、043、044、045、046、047、048，重复执行已完成版本时写入数为零。每次迁移后重新检查结构。完毕后再初始化新校或启动现有学校应用，并核对首个业务请求及健康状态。
- 每个命令使用同一个禁止自动重连的 MySQL 会话申请本库的 `GET_LOCK`。锁冲突直接退出。锁只约束使用同名锁的迁移工具，仍需保证维护期间没有业务写入和并行 DDL。

**升级至 [040](../infra/mysql/init/040_required_stages.sql)** 后，业务结构共 110 张表、7 个视图和 1038 个业务列，另有迁移历史表。新表 `campus_flow_requirement` 只给本校应用 SELECT、INSERT，升级已有学校时需补授 INSERT。新列 `campus_flow_snapshot.required_version` 默认 0，采用部门负责人和财务必经的初始配置，不回填历史签署、不变更在途路线。

上线前核对启用的短流程并按学校决定调整。采用更严格要求后，若需放宽，请在「必经岗位」追加新版本，切勿删除旧版记录。旧程序不识别岗位要求，不能直接切回旧程序继续接收新报账。回退时停写并按学校确认的备份恢复和单据核对方案执行。

**升级至 [046](../infra/mysql/init/046_school_points.sql)** 后有 140 张业务表、8 个视图、1312 个业务列，迁移历史表另计。已跟踪的 045 库按常规执行 `plan/apply/check`。已核实为 045 的无历史库首次执行 `plan` 和 `apply` 时附加 `--baseline=045`。迁移只增加 `campus_point_plan` 与 `campus_point_event`，不改个人账户或既有调用，不回填历史试算。存量学校按上文执行 `regrant` 再 `audit`，应用对两表仅有查询、追加权限，备份账号只读。核实学校套餐未启用时两表为空。

迁移会核对套餐版本、请求号和计费来源的唯一约束以及事件关联的套餐版本。备份和恢复会使用[同一组查询](../scripts/point-integrity.sql)检查版本连续、追加额度和价格、事件的套餐及原始调用。模型重试跨月按首次接纳月份和模型核对。仅核查已产生的试算事件，历史调用和未开启试算的月份无需补录。可运行 `pwsh -NoProfile -File scripts/school-migrate.test.ps1 -PointsOnly`，单独验证 045、046、047 升级和 048 首次登记、旧个人积分保留、套餐与来源偏差、重复执行和请求幂等索引缺失拦截。

**升级至 [045](../infra/mysql/init/045_travel.sql)** 后有 138 张业务表、8 个视图、1281 个业务列，迁移历史表另计。新增出差标准、差旅单、预占流水、报账关联、操作历史、借还款和凭证七张表。经费汇总纳入未转报账的差旅预占。原有差旅类普通报账保持原付款路径，升级不推断历史借款。升级时同步检查应用授权和备份账号读权限，重跑经费、档案和差旅对账，确认校内标准发布后再开放新申请。参见[办理规则](travel.md)。

可在独立测试环境运行 `pwsh -NoProfile -File scripts/school-migrate.test.ps1 -TravelOnly`。该演练使用 13386 和 13396 两个本机端口，验证 044 带档案升级、差旅收付和预占对账、错误凭证阻断备份及加密恢复。详见[差旅验收](../output/差旅报销与借款/验收记录.md)。

**升级至 [044](../infra/mysql/init/044_purchase_stock.sql)** 后有 131 张业务表、8 个视图、1197 个业务列，迁移历史表另计。新增 6 张表及 `campus_purchase_share` 视图，更新 `campus_purchase_current` 按有效分摊金额计算报账中和已核销金额。旧批次的 `invoice_id` 按原批次全额回填至分摊表，旧票登记为蓝票，退回票不占用有效票号和摘要。迁移不补造历史库存，需按实物核对后再登记入库。切换前核对旧采购的验收额、报账中金额、已核销额和预占余额，检查有效票号及文件摘要的唯一索引。升级后统一启用新版 API 和双端，禁止旧版继续写入整批关联。

用授权工具为新增表补齐最小权限。应用仅可查询和追加 `campus_purchase_allocation`、`campus_purchase_credit_part`、`campus_stock_item` 和 `campus_stock_move`，可更新 `campus_purchase_credit` 和 `campus_purchase_paper`，均不可删除。上线后按[采购分摊、红冲和库存规则](purchases.md)复核历史单据与新增流水。

**升级至 [043](../infra/mysql/init/043_meeting_tasks.sql)** 后有 125 张业务表、7 个视图、1138 个业务列，另有迁移历史表。用授权工具为五张新增表补齐权限。纪要、幂等请求、办理事件和附件关联只读及追加，任务表可更新但不可删除。迁移会扩充微信消息类型 followup。旧会议继续使用原参会名单，未发布纪要时详情返回空材料列表、空任务列表和 null 纪要。上线后核查[督办巡检与访问范围](meetings.md)。

**升级至 [042](../infra/mysql/init/042_leave_attendance.sql)** 后有 120 张业务表、7 个视图、1094 个业务列，另有迁移历史表。按迁移工具为现有账号补授八张新增表的权限。请假制度变更历史、工作日计时明细和证明关联只允许读取与追加。申请方案、审批岗位和年度规则可更新，不可删除。个人额度及校历日期允许恢复默认。遗留假单保留原单、事件与一级审批，按默认工作周折算工时。上线前按[请假和考勤规则](leaves.md)核对本校额度与假期安排。

**升级至 [041](../infra/mysql/init/041_archive_evidence.sql)** 后有 112 张业务表、7 个视图、1049 个业务列，另有迁移历史表。升级时给现有应用账号补授本校 `campus_archive_evidence` 和 `campus_archive_part` 的 INSERT，并确认这两张表与 `campus_archive` 仅允许 SELECT 和 INSERT。迁移工具会核对版本列默认值、证据表主键、关联列、二进制存储类型和分件序号约束。

旧档案的 `evidence_version` 保留为 0。升级不调用 OCR、不补造归档证据。新版终审时随归档写入版本 1、清单和连续分件。停写后再切换到新版，避免旧程序继续写入没有证据快照的归档。完成迁移后，选取一笔旧档和一笔新版归档，核对历史标识、原件及复核结论，再按[学校备份演练](school-operations.md)恢复验证。

## 验证与故障处理

工具比对专库名、现有学校唯一身份、表和视图集合、InnoDB 引擎、视图可查询性及 032 起的列名和基础类型。另查财务交接视图、角色、消息类型、预约枚举、系统操作人约束及附件保护等关键变化。034 对应 94 张业务表、7 个视图和 869 个业务列。035 对应 95 张业务表、7 个视图和 883 个业务列。036 对应 98 张业务表、7 个视图和 915 个业务列。037 对应 101 张业务表、7 个视图和 946 个业务列，另查样本来源及逐例计费的唯一索引。038 对应 103 张业务表、7 个视图和 968 个业务列，另查审批分派和签署记录的主键、每人每单版本唯一性、归档层级约束及代理视图中的签署位。039 对应 109 张业务表、7 个视图和 1034 个业务列，核对批次幂等键、有效付款占位、流水号、回单摘要和凭证唯一索引，以及岗位分离、占位状态、银行实录金额为正和冲正方向约束。迁移历史表另计。以上比对无法还原旧库当初执行的 SQL，也不覆盖每项约束、列长度和视图逻辑，因此首次接管需要可信版本记录。

`campus_schema_history` 记录版本号、文件名、SHA-256 小写十六进制摘要、状态和 UTC 起止时间。计算摘要时按 UTF-8 读取文件，仅将 CRLF 转为 LF。首次接管记录为 `baseline`，表示确认的存量版本。新执行的版本先独立提交 `running`，SQL 与结构检查成功才改为 `applied`。后续版本只追加新文件，禁止改名、修改和重排已发布的文件。新增 DDL 时同步维护列、约束与视图检查及测试。

发现 `running`、缺号、摘要不匹配、未知对象、学校不符或数据库版本较新时，停止流水线。MySQL DDL 可能已部分提交。保留原库和出错版本，核对错误编号及数据库日志，使用匹配版本的备份在隔离环境恢复并验证，确认后再安排切换。不要删历史记录、强制标记成功或盲目重跑 DDL。

## 离线验收

```sh
node --test scripts/school-migrate.test.mjs
pwsh -NoProfile -File scripts/school-migrate.test.ps1
bash scripts/school-migrate-ci.sh
```

单独验证电子档案可运行 `pwsh -NoProfile -File scripts/school-migrate.test.ps1 -ArchiveOnly`。该命令运行 040 至 048 的场景。测试覆盖 040 升级后旧档不补录、041 重放、版本默认值偏差、归档编号错配、清单损坏、缺少分件及替换分件后重算摘要。再用包含二进制分件、中文 OCR 标注、银行回单和凭证的合成学校库完成加密备份与隔离恢复，核对分件数和整库摘要。

第一条检查版本、参数、TLS、授权范围与异常历史，不访问数据库。第二条需在 Windows 上运行 PowerShell 7.2+，依赖项目已缓存的 MySQL 8.4.13.1 压缩包，独占 127.0.0.1 的 13386 端口，付款及档案恢复测试还需独占 13396。十八个迁移场景分别验证空库、032／034／035／036／037／038／039／040／041／042／043／044／045／046／047 升级、048 基线登记及撤去 ALTER 权限导致的中断。036 升级后须保留已结算连接测试的 Token 和费用，037 升级验证旧审批数据和样本去重索引，038 升级后验证签名唯一索引漂移会被拒绝，039 升级后验证重复付款防护缺失会被拒绝。还检查锁冲突、重复执行、学校身份、摘要和列漂移。加 `-GrantsOnly` 只跑新校流程，含应用修改历史表、备份写入业务表、备份修改模型调用日志、应用改写评测费用关联、迁移账号跨相似库名建表等拒绝测试。实例在每个场景结束时停止，演练数据保留在 `.local/verification/school`。请与其他学校模式演练串行执行。

`-GrantsOnly` 还覆盖存量授权偏差、只读复查、显式收窄、重复执行和历史写入正反例。`-RcUpgrades` 单独跑 035、036、037、038、039、040、041、042、043、044、045、046、047 升级和 048 基线。`-PaymentOnly` 单独跑 038、039、047 升级和 048 基线，验证旧库不生成付款记录、重复执行安全以及防重索引和约束漂移拦截。测试在临时学校库内为已有档案写入合成付款、冲正和重付记录，复用整库对账查询分别检查明细、银行付款实录、银行冲正实录和红字凭证一分钱的差异。测试还会修改一份合成回单，验证对账和备份均能拦截损坏，最后将未损坏的备份恢复至独立空库，核对回单、凭证数量和全库摘要。`-ApprovalOnly` 单独跑 037、039、040 升级，检查必经岗位列默认值、历史签署、会签代理限制、简化流程核账和缺少加签意见的归档拦截。第三条在 Linux Docker 测试机自建一次性网络与 MySQL 8.4 容器，构建交付迁移镜像，验证空库、035、036、037、038、039、040、041、042、043、044、045、046、047、048、权限正反例、授权收窄和重复升级。不映射宿主端口，不传入正式凭据。结束时仅清理本次随机命名的测试资源。
