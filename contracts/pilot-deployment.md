# 校园 OA 本机试点验收与发布演练

本页仅覆盖 Windows 本机试点。正式学校按[Linux 交付](linux-delivery.md)或[Windows 单校部署](school-deployment.md)办理。无缓存构建、跨版本迁移、故障回退和双引擎灾备先看[固定发布前验收](linux-release-lab.md)的适用范围。Windows 验收通过后仍需在隔离环境验证中文预览、冷构建及恢复。

本机验证使用合成单据、独立账号、固定回环端口和本地微信模拟服务。发布演练运行编译后的 Web、H5、Java 和 Python 服务。学校服务器、真实微信和日常业务流量均保持原状。结果见[本轮验收记录](../output/试点上线准备/验收记录.md)。

校方运行模式的建校命令、独立校库校验及隔离启动测试见[单校部署说明](school-deployment.md)。本页的本机发布包默认仅用于演练。

## 复验一次完整版本

在 Windows x64 项目根目录以 PowerShell 7.2 或以上运行。使用项目已有的 JDK 25、Maven、本地 MySQL 8.4 安装包、Node 和 npm、两个前端的依赖、Edge 和 Playwright、uv、风控与 OCR 虚拟环境、离线模型及包缓存。使用的 Node 需支持 TypeScript 类型擦除和测试文件通配符。本轮使用 Node 26。先按[安装说明](../README.md)和 [OCR 说明](../services/risk/OCR.md)准备环境。离线依赖不全时应先补齐，不要关闭测试项。

```powershell
.\scripts\pilot-check.ps1 -Phase All
```

每次自动生成新版本名，也可加 `-ReleaseId` 指定唯一编号。已存在的发布目录不会被覆盖。构建期间不要单独执行前端构建或清理输出目录。入口持有文件锁，第二次启动会被拒绝。各阶段也可单独执行，先对当前源码执行 `-Phase Build`，依次复测失败阶段，正式验收重跑 All。

| 阶段 | 内容 | 本机独立 MySQL 端口 |
| --- | --- | --- |
| Build | 离线编译，Java、Web、小程序、Python 测试，真实 OCR 推理，二维码、微信产物、接口与质量检查 | 无 |
| Office | 草稿续填、并发保存、组织导入、代理与交接、一句话填单 | 13326、13336、13346 |
| Finance | 预审边界、扫描、原文定位、纠错、制度分档、财务复核和归档 | 13346、13356 |
| Formal | 单独重跑 Finance 中的正式制度、二审风险交接和双端复核用例 | 13356 |
| Accounts | 微信模拟、外协、食安、陪餐、智能体、采购、并发审批与账务核对 | 13316 |
| Release | 打包、摘要校验、部署、权限及办公场景、重启后复查 | 13366 |

在上述任一阶段后追加 `-WithSchool` 可继续执行学校空库演练，包含向导首屏、名册导入、首单归档、HTTPS、加密备份、恢复对账和维护验证。请先保证已有最新 Web 构建产物，完整执行可直接用 `-Phase All -WithSchool`。包含 Office 阶段时还会等待一次真实代理生效和到期，复核向导与待办。学校隔离 MySQL 端口为 13386 和 13396，详见[新校开通](school-onboarding.md)。

运行目录为 `.local/verification/runs/<本次编号>`。逐项检查 `summary.json` 的退出码、最后的停库结果和命令总退出码。某项失败时在同目录查对应日志。部署中的细节在 `.local/verification/release/scenarios`，下一次复查可能更新同名文件。不要对外共享此目录、登录信息、签到码或备份。独立测试库会保留数据，已有演练单据会按编号继续验证。脚本退出时仅关闭本次启动的测试库。异常中断后用 `scripts/mysql.ps1 -Action status` 加对应的测试开关先确认身份，再用相同开关停库。省略开关会选中日常库。

## 测试数据保留规则

Windows 端只管理从启用规则起由脚本创建、带有独立编号的合成学校测试库。日常库、正式校库、人工恢复库、历史无标记目录，以及微信、草稿、审批、预审、制度、审核、发布、压测等复用库均保留。运行前后检查项目盘空间，试点脚本还在每项验收前检查。低于 50 GiB 时控制台会提示，空间紧张也不会扩大清理范围。

| 入口或结果 | 何时回收 |
| --- | --- |
| `school-migrate.test.ps1` 各独立场景和普通 `school-check.ps1` | 成功且安全停库后立即回收本轮临时数据库 |
| `school-check.ps1 -Operations` 或 `pilot-check.ps1 -WithSchool` 触发的完整学校验收 | 按完成时间保留最近 3 次成功环境，主库和对应的恢复库算一组 |
| 已结束且能确认停库的失败测试 | 从失败结束时保留满 168 小时，到期后在下轮清理时回收，不占用成功名额 |
| 运行中、强制中断、重启过、发生改动、文件占用或归属不明 | 跳过并保留现场，先核对日志和实例状态 |

只回收 `.local/verification/school/<编号>` 和 `school-restore/<编号>` 内经过验证的 `pilot/.local/mysql-instance/data`。报告、日志、附件、加密备份、恢复介质与发布包原样保留。请勿移动或复制 `.qa-owner` 与 `.local/verification/test-retention/<编号>.json`。回收后记录改为 `.retired`，可按编号追查。WSL 完整演练另按[双机验收规则](linux-release-lab.md)处理。

学校测试结束和试点脚本收尾时会执行清理。长期不跑测试时，可在项目根目录按需执行以下命令，无需安装常驻服务。

```powershell
# 预览。keep 表示保留，eligible 表示可回收，skip 表示跳过
pwsh -NoProfile -File scripts/test-lifecycle.ps1
# 按相同规则复核后执行。不会强制关闭进程
pwsh -NoProfile -File scripts/test-lifecycle.ps1 -Apply
```

## 查看候选包和演练回退

版本位于 `.local/verification/release/bundles/<编号>`。清单覆盖 API JAR、静态文件、风控及识别服务源码和 OpenAPI，另核对运行程序摘要。该目录依赖本机运行时、模型及脚本，不携带账号、数据库或小程序发布凭据。保留独立的清单摘要，校验不一致时停止切换。

```powershell
$id = Read-Host '输入已验收的本机版本号'
node scripts/pilot-package.mjs verify $id
if ($LASTEXITCODE) { throw '发布包校验未通过' }
node scripts/pilot-release.mjs $id check
if ($LASTEXITCODE) { throw '部署检查未通过' }
node scripts/pilot-release.mjs $id serve
```

访问 [Web](http://127.0.0.1:15173/) 或 [H5](http://127.0.0.1:15174/)。静态服务只提供清单内的文件，接口仅转发到本机 18180。如该端口已占用，脚本会改用隔离端口 18181 并在日志注明。两个端口都占用时停止验收。风控在 18110。按 Ctrl+C 停止应用。单独调用发布脚本会保留独立数据库，结束后执行 `.\scripts\mysql.ps1 -Action stop -ReleaseTest`。不要转发这些端口到公网。

1. 操作前记录版本和清单摘要。按[备份与恢复](backup.md)验证快照可恢复，确定学校允许的恢复点和最长中断时间。
2. 如发现越权、重复扣减、档案或附件不一致，停止开放新业务，保留日志、错误单号和当前数据。先核对数据库迁移是否兼容旧程序。
3. 结构兼容时停止当前应用，以上一已验收编号运行上面的校验和检查，再用 `node scripts/pilot-release.mjs $id verify` 复核同批测试数据。确认无误后再提供预览。演练只验证同结构程序切换。
4. 结构不兼容或数据损坏时，保留现库，另建空库恢复。核对导出摘要、附件、审批、预算和档案，列出快照后需补录的变动。经校方授权才能进行实际数据切换，脚本没有覆盖源库的入口。

## 校方试点放行条件

- 校方提供独立试点域名和 HTTPS 服务、隔离数据库、受控运行账号和日志保留方式。使用实际试点人员复核部门、财务和外协权限，关闭演示身份及测试数据入口。
- 在目标环境核对预算年度、材料制度版本、审批链、微信模板、异常告警和服务自动恢复。按学校预估高峰做容量测试，记录延迟、错误和恢复情况。现有并发用例仅验证关键业务约束。
- 按[真机验收清单](mini-device.md)完成 iOS 与 Android 现场联调。确认登录、拍照、下载、扫码、订阅和实际送达后再扩大范围。
- 在受控介质完成异机恢复演练，落实保管人、周期、保留期及告警。当前 DPAPI 快照依赖原 Windows 用户配置。正式学校按[单校备份与恢复](school-operations.md)验证独立密钥和隔离空库恢复，记录真实恢复点及耗时。
- 发布后由试点教师、部门审批人、财务分别核验一笔小额测试单的退回、补正与归档。核对预算及归档记录后再开放下一批用户。
