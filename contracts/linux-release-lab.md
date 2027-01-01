# 固定 WSL 发布前验收

## RC4.1 的适用范围

**当前双 WSL 全新构建会在处理 API 配方时停止。** `deploy/Dockerfile.api` 用构建期只读挂载加载 `services/risk/tests/digital_invoice_fixture.py` 检查中文 PDF。`scripts/lab-cold.py` 在移除已知缓存挂载后拒绝其他所有挂载，默认和 `--regional` 两条路径都会报 `Review new build mounts before running a cold build`。这是本机配方检查，和 Coolify 的 pip 下载超时分开处理。

可先在具备 Docker、OpenSSL 和浏览器依赖的隔离机按[容器交付](container-deployment.md)执行 `python3 -B scripts/container-check.py --live --journey`，再做[OCR 成品检查](linux-ocr-image.md)。这些结果只覆盖对应检查。RC4.1 双 WSL 无缓存构建、故障回退和灾备全流程仍须另验，不能沿用 V11 的历史通过记录。

后续修订脚本时，单独审查该合成样例的源、目标和只读属性，保留未知挂载拒绝及中文检查，分别复跑默认源和区域源。以下为兼容版本的完整操作流程。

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
2. 冷构建 API、Web、迁移和备份四个镜像，校验仓库版本、基线、构建参数和镜像 ID。生成带不同构建号的同代码对照包。第一批使用对照包，第二批为候选，第三批尝试切回对照构建并制造故障。两次构建业务代码相同，数据库跨版本能力另做专项验证。
3. [数据库结构升级](schema-migrations.md)用原始 001 至 046 脚本和合成旧业务建库，在 047 DDL 提交后中断。必须阻止直接重放和直接降级，验证加密备份在新目录恢复后可再升级、按差集补权、再次执行零变更。
4. 独立禁网容器验证 MySQL 8.4.7 初始化完整库时会在写库前停止，再从 8.4.7 的结构 004 升到当前 8.4 镜像和最新结构，验证新写入。回退用升级前正常停机的冷副本，复核教工与附件。禁止将升级后的数据目录交给低版本引擎。该项不覆盖 MySQL 5.7、8.0 或 9.x。
5. [公司网关](company-coolify.md)使用本地模拟 TLS 上游。验收代理边界、合成校密钥、扣费、重放和退还。验收只需要本地 Node 24 基础镜像和 Docker Compose，无需配置任何真实 Key。
6. 用正式脚本签发并安装包含 MySQL 的学校离线包，导入授权、组织和教工，配置制度、审批人、预算，完成报账、补件重提、四级审批、支付、凭证四方对账、归档重印、原件核对、请假和会议。使用实际 Web 网关进行 HTTP 验证，未覆盖微信真机。
7. 第二批升级并复验，第三批仅停止经过校名、标签、镜像、实际端口和完整容器 ID 核对的 Web。观察健康失败，恢复第二批，验证原签收凭据、业务摘要和公司取消记录。
8. [跨机恢复](linux-dr.md)使用新的加密快照、签名发布包与一次性目标身份。目标在独立卷中禁网恢复，重建临时凭据，启动数据库、API 和 Web 并回放业务，源机验证签名回执。两套 WSL 共用 Windows 宿主机、物理磁盘和内核。物理机断电、异地介质、DNS 切换和正式 RTO/RPO 另验。

证据保存于 `.local/verification/release-lab/<批号>/<本次尝试号>.json`。冷构建日志位于发布机 `/opt/smartoa-release/<批号>/cold/`。复跑会再次验明镜像，重新跑数据库和网关，业务步骤只跳过已完成的检查点。失败时查看报告中的 step 和日志。已产生部分部署或订单且无成功标记时，保留现场，不要手改检查点。跨月、源码提交变更、制品丢失时另开新批次。恢复机须无任何运行或已停止容器。专用端口已占用时核实归属，切勿强停其他项目。

## 磁盘和回收

首次建议为两台测试机和构建额外预留 50 GB 以上，检查 Windows 数据盘实际剩余空间。交付和接收两端会生成多份离线 tar，本次每轮约 15 GiB。脚本保留证据，不自动删除。仅在验收完成后按需回收，例如批号为 `abcdef123456`。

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
