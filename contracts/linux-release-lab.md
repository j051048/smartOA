# 固定 WSL 发布前验收

## RC4.3 的适用范围

RC4.3 的 `scripts/lab-cold.py` 剥离已知的 Maven、pip 和 npm 缓存挂载，单独核对 API 配方的 `services/risk/tests/digital_invoice_fixture.py` 与中文预览检查命令。样例独立复制到构建阶段并设为 `0444`，再只读挂载。即使私有检出的源文件权限为 `0600`，`campus` 用户也能执行检查，样例不会被打入运行镜像。未知挂载、读写挂载、错误源或目标以及遗漏检查都会中止。RC4.1 原脚本会把这个只读样例一并拒绝。

可用 `python -B -m unittest discover -s scripts -p test_lab_cold.py` 复核默认源、区域源和异常挂载。按[容器交付](container-deployment.md)与[OCR 成品检查](linux-ocr-image.md)复查成品。配方单测、单容器启动和 V11 历史记录均不能替代本轮完整演练。

若构建已开始下载依赖后超时，应保留日志并检查相应软件源。切换源时开新批次，同一批次续跑须保持原构建模式。

## 本机每次发版

在项目根目录双击 [release-lab.cmd](../release-lab.cmd)。先完成 Windows 的 `pilot-check.ps1 -Phase Build` 和部署脚本全套 Node 测试，再执行独立 WSL 实机演练。只有全部完成、最后出现 `PASS`，并且同一批号目录新增了 `passed.json`，才能在验收记录中填通过。脚本不会推 GitHub、发布学校、操作私人 Coolify 或调用真实付费模型。

保留两个 WSL 实例及其虚拟磁盘，Windows 日常预览和 V10 校码 `schooltest` 保持原样。新批次的临时校码为 `rc` 加 12 位随机小写十六进制数。首页仅绑定 127.0.0.1 的 28080，灾备回放仅使用 18081，验收后停止临时服务。每次新开学校，使用当月的测试合同、签发密钥和合成数据。

| 操作 | 从项目根目录执行 |
| --- | --- |
| 复查发布机 | `pwsh -NoProfile -File scripts/lab-wsl.ps1 Check` |
| 复查空闲灾备机 | `pwsh -NoProfile -File scripts/lab-wsl.ps1 Check -Recovery` |
| 仅做 WSL 演练，用已提交的 HEAD 构建 | `node scripts/release-lab.mjs --confirm schooltest --regional` |
| 加入本地已跟踪文件的改动 | `node scripts/release-lab.mjs --confirm schooltest --regional --workspace` |
| 从上一轮已完成的步骤继续 | `node scripts/release-lab.mjs --confirm schooltest --regional --resume 12位批号` |

**构建内容。** 使用本机受信任的工作区脚本驱动验收，镜像上下文来自 Linux 新建的 Git 克隆。双击入口包含 `--workspace`，会把 apps、services、infra、deploy、scripts、版本基线、OpenAPI 及 Docker 忽略规则中已跟踪的改动应用到演练机的临时提交。新建的未跟踪文件不会自动进入学校镜像。临时提交只用于试验，正式放行时应把要发布的文件纳入同一 Git 提交，用干净工作区按 HEAD 重跑，确认报告的 `cold.version.commit` 与待发版本相同。

**依赖来源。** 默认双击使用 `--regional`。临时构建阶段通过中科大 Debian 源安装 Maven 和 JDK 25，通过阿里云 Maven、阿里云 PyPI 与官方 PyPI、npmmirror 下载依赖。保留依赖锁、模型摘要和运行探针。去掉该参数可使用原 Dockerfile 的上游镜像与软件源。四个候选镜像全部使用 `--no-cache --pull`，另移除 BuildKit 的 Maven、pip、npm 缓存挂载，拒绝未知挂载。构建从空源码目录和依赖环境开始。Docker 仍可复用校验一致的基础镜像内容。不会清空整机镜像或缓存。首次构建需要联网，离线安装、业务、故障、灾备和模拟 AI 均不需要公网模型、生产数据库或微信凭据。

## 验收范围和证据

1. 两台主机都使用独立 Docker Engine，执行时加跨进程锁。禁止共享 Docker Desktop 引擎。源机 `SmartOA-Lab2404` 和恢复机 `SmartOA-DR2404` 的引擎指纹必须不同。
   两套 WSL 可能共享网络转发规则。脚本先等空闲恢复机引擎就绪，再启动发布机，使发布机能恢复已有网桥。若仅发布机在运行，脚本会在唤醒恢复机前停止。用 `wsl.exe --list --running` 查看状态，确认没有其他任务后退出闲置的验收终端，等待该发行版自然退出，再用原命令续跑已有批次。不要强停其他发行版、清空防火墙或手工改写验收标记。
2. 冷构建 API、Web、迁移和备份四个镜像，校验仓库版本、基线、构建参数和镜像 ID。生成带不同构建号的同代码对照包。第一批使用对照包，第二批为候选，第三批尝试切回对照构建并制造故障。两次构建业务代码相同，数据库跨版本能力另做专项验证。
3. [数据库结构升级](schema-migrations.md)用原始 001 至 046 脚本和合成旧业务建库，在 047 DDL 提交后中断。必须阻止直接重放和直接降级，验证加密备份在新目录恢复后可再升级、按差集补权、再次执行零变更。
4. 独立禁网容器验证 MySQL 8.4.7 初始化完整库时会在写库前停止，再从 8.4.7 的结构 004 升到当前 8.4 镜像和最新结构，验证新写入。回退用升级前正常停机的冷副本，复核教工与附件。禁止将升级后的数据目录交给低版本引擎。该项不覆盖 MySQL 5.7、8.0 或 9.x。
5. [公司网关](company-coolify.md)使用本地模拟 TLS 上游。验收代理边界、合成校密钥、扣费、重放和退还。验收只需要本地 Node 24 基础镜像和 Docker Compose，无需配置任何真实 Key。
6. 用正式脚本签发并安装包含 MySQL 的学校离线包，导入授权、组织和教工，配置制度、审批人、预算，完成报账、补件重提、四级审批、支付、凭证四方对账、归档重印、原件核对、请假和会议。使用实际 Web 网关进行 HTTP 验证，未覆盖微信真机。
7. 第二批升级并复验，第三批仅停止经过校名、标签、镜像、实际端口和完整容器 ID 核对的 Web。观察健康失败，恢复第二批，验证原签收凭据、业务摘要和公司取消记录。
8. [跨机恢复](linux-dr.md)使用新的加密快照、签名发布包与一次性目标身份。目标在独立卷中禁网恢复，重建临时凭据，启动数据库、API 和 Web 并回放业务，源机验证签名回执。两套 WSL 共用 Windows 宿主机、物理磁盘和内核。物理机断电、异地介质、DNS 切换和正式 RTO/RPO 另验。

证据保存于 `.local/verification/release-lab/<批号>/<本次尝试号>.json`。冷构建日志位于发布机 `/opt/smartoa-release/<批号>/cold/`。复跑会再次验明镜像，重新跑数据库和网关，业务步骤只跳过已完成的检查点。失败时查看报告中的 step 和日志。已产生部分部署或订单且无成功标记时，保留现场，不要手改检查点。跨月、源码提交变更、制品丢失时另开新批次。恢复机须无任何运行或已停止容器。专用端口已占用时核实归属，切勿强停其他项目。

## 磁盘和回收

首次建议为两台测试机和构建额外预留 50 GiB 以上。启动器在开始、续跑、每 30 秒和结束时检查 Windows 交换盘，还在 WSL 步骤中检查两台 Docker 数据盘。任一盘低于 50 GiB 时会在控制台预警。每轮仅交付和接收端的离线 tar 就可能占约 15 GiB，镜像层、临时库和恢复介质还会占用额外空间。开始生成恢复介质前，交换盘不足 4 GiB 会暂停，请核对两个虚拟磁盘所在物理盘的余量后再续跑。4 GiB 只是临时保护线，不能据此判定空间充足。

发生重启时，先看最后完整的 JSON 记录、Ubuntu 内的 .ok 标记和实际运行版本。逐步记录采用先落盘再替换的方式。开始注入故障前，脚本只等待同一批次原 API、Web 的启动状态转为健康。镜像错位、容器已停或不健康会中止。启动等待不会重新办理升级。如需重跑，保持同一批号、源码和软件源。不要手工伪造签收、备份或检查点。

新建演练时，源机在独立的批号目录中创建 `retention.owner`。旧批次和旧版续跑都不会补写归属标记。启动时，已标记的失败批次从最近一次失败结束起保留至少 7 天。满 7 天后提示人工复核，避免误删可续跑的现场、安装失败的临时学校或仍需调查的证据。

完整验收成功并停放后，脚本保留同一对引擎最近 3 次已通过、且仍可核实的完整环境。只有比其更早的已标记批次才会自动回收。清理需重新获得源机独占锁，先比对通过记录、源机停放时间和验收报告，再逐批复用下方回收工具的试算与签名验证。当前批次、存在运行中尝试的批次、签名或归属无法核实的环境均跳过。历史报告、备份、数据卷、恢复机和 Windows 交换介质始终保留。维护失败会在控制台提示，验收结果仍可直接查看。

未纳入自动管理的历史成功批次仍可在确认不再需要原环境后按需回收，例如批号为 `abcdef123456`。

```powershell
wsl.exe -d SmartOA-Lab2404 -u root --exec bash scripts/lab-run.sh retire --confirm schooltest abcdef123456
# 确认以上试算显示正确的临时学校和范围后再执行
wsl.exe -d SmartOA-Lab2404 -u root --exec bash scripts/lab-run.sh retire --confirm schooltest abcdef123456 --apply rcabcdef123456
```

回收要求已验证的灾备签名、停机标记、四个已退出的指定容器和两个空网络。只移除该轮源机的停止容器、专属网络和明确列出的 tar。保留数据库、加密备份卷、目标恢复卷、镜像、日志、签收和 Windows 交换目录。回收后不能用原批次重新发包。不要对这两台机器运行全局清理命令。虚拟磁盘内部释放的空间可以供后续演练使用，Windows 卷上 VHDX 文件大小可能维持不变。

## 初次迁移到另一台 Windows 电脑

先按[原始演练机准备](linux-lab.md)准备 WSL 2、Ubuntu 24.04 x86_64、Node.js 24、PowerShell 7、Git 和项目的本机构建依赖。仅在新机执行以下命令。已装好的环境使用 Check。

```powershell
pwsh -NoProfile -File scripts/lab-wsl.ps1 Create -ConfirmSchool schooltest
pwsh -NoProfile -File scripts/lab-wsl.ps1 Provision -ConfirmSchool schooltest
pwsh -NoProfile -File scripts/lab-wsl.ps1 Create -ConfirmSchool schooltest -Recovery
pwsh -NoProfile -File scripts/lab-wsl.ps1 Provision -ConfirmSchool schooltest -Recovery
```

可按[原始演练说明](linux-lab.md)用经校验的 Ubuntu 官方 WSL 文件分别导入。新建实例需启用 systemd，保持原生 Docker socket，不启用 Docker Desktop 对这两台发行版的集成。Provision 面向空机，实际依赖与权限仍要通过 Check。虚拟磁盘位于 `.local/wsl-lab2404`、`.local/wsl-dr2404`，移交源码时不要附带 `.local` 或签发材料。
