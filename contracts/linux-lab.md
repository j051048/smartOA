# 在独立 Ubuntu 24.04 中演练学校交付

下文保留 V10 固定试办校的操作说明。日常发版先查[双 WSL 一键验收](linux-release-lab.md)的适用范围。RC4.1 的中文 PDF 样例挂载会触发冷构建脚本检查，可先按[容器交付](container-deployment.md)做独立联调，保留双 WSL 待验项。

只使用 `SmartOA-Lab2404`、`schooltest` 和合成数据。学校服务从 Windows 访问 [本机 18080](http://127.0.0.1:18080/)，临时恢复验证占用 18081。MySQL 留在专用内网。公司签发与学校部署在同一台测试机用不同目录演练，正式交付必须按[交付手册](linux-delivery.md)分离密钥、设备和人员。

本轮实测详情见[真实服务器模拟验收记录](../output/商业交付V10/验收记录.md)。

## 查看已有演练机

在项目根目录运行以下 PowerShell 命令。Check 会唤醒已有演练机。需要持续浏览时保留 WSL 终端，避免最后一个会话结束后 WSL 回收实例。

```powershell
pwsh -NoProfile -File scripts/lab-wsl.ps1 Check
wsl.exe -d SmartOA-Lab2404 -u root
```

进入 Ubuntu 后，在项目根目录查看已签收版本和容器状态。已有实例跳过下面的创建与首装步骤。

```bash
bash scripts/lab-school.sh status --confirm schooltest
bash scripts/lab-school.sh verify --confirm schooltest
```

自动验收会更换初始口令。登录账号为 `school_admin`，口令对应文件中的 `admin` 字段。`staff` 是合成教职工凭据的生成种子，不能直接用于登录。专属账号文件在 `/srv/smartoa/schooltest/lab/accounts.json`，只允许演练机 root 访问。只在受控本地终端内使用，切勿上传、发群或复制到源码。验收复跑需要保留原版本、账号、业务记录和当月授权。跨账期或手工修改数据后需另行核对基线。

**保留虚拟磁盘**　此机位于项目下的 `.local/wsl-lab2404`。禁止在清理构建缓存时删除、移动此目录，交付源码包也不要携带 `.local`。原来的 Windows 预览、Docker Desktop 和其他 WSL 发行版各自独立。无需为此实例启用 Docker Desktop 的 WSL 集成。

## 从空白测试机重建

准备支持命名发行版的 WSL 2、PowerShell 7、可用的 18080 和 18081 端口以及足够空间。镜像、发行库、客户包、接收目录、历史版本和恢复卷各占空间。按本次三批演练建议至少预留 50 GB，并检查 Windows 数据盘余量。

```powershell
pwsh -NoProfile -File scripts/lab-wsl.ps1 Create -ConfirmSchool schooltest
pwsh -NoProfile -File scripts/lab-wsl.ps1 Provision -ConfirmSchool schooltest
pwsh -NoProfile -File scripts/lab-wsl.ps1 Check
wsl.exe -d SmartOA-Lab2404 -u root
```

若在线发行版下载较慢，Create 可追加 `-UbuntuFile <本机 .wsl 文件> -Sha256 <官方摘要>`。在 [Ubuntu 24.04 官方发行目录](https://releases.ubuntu.com/24.04/) 独立核实 amd64 的 SHA256SUMS。Provision 限新建空机，使用既有 bootstrap 安装本机 Docker 和依赖，额外装 Buildx、Git、openpyxl。测试机禁用宿主 Nginx 的自启动，保留容器 Web。网络受限时可先准备 Node 22 或 24、使用签名的 Ubuntu 软件仓库，再按[主机准备](linux-host.md)检查。不要在真实学校禁用宿主 HTTPS 入口。

## 从源码到业务签收

在测试机的 Linux 文件系统准备包含演练脚本的干净 Git 检出。先运行 `node scripts/release-baseline.mjs --clean`。用公司演练密钥签发的授权仅用于本月，勿跨月执行三批签收。以下每一步成功后再继续。

```bash
lab() { bash scripts/lab-school.sh "$1" --confirm schooltest "${@:2}"; }
lab init
lab issue 1
lab install
lab start
```

- `init` 只接受空测试机，建立合同、套餐、独立授权和发行密钥。公司台账在 `/srv/lab-company`，学校目录在 `/srv/smartoa/schooltest`。
- `issue` 使用当前干净版本执行真实 Docker 构建。已用相同提交准备四个带版本标签镜像时可改用 `lab pack 1`，首次还需要本地 `mysql:8.4`。两种路径均验签并生成整校 tar。
- `install` 离线验签、配置 MySQL 专网与证书、迁移、授权数据库账号并启动学校。进入中断状态时先检查记录，按[现场续办](linux-delivery.md)处理，勿再执行初始化。
- `start` 只跑一次，完成首次改密、Excel 人员导入、制度预算配置、退回补件、四级审批、付款凭证、授权和公司签收。出现错误应按报出的业务步骤核实，不可删除校库后假装续办。后续验证用 `lab verify`。

## 升级、故障和灾备

切换到与第一批不同的有效 Git 提交，保留同一演练机、台账和学校。第二批完成签收后再切换到第三个不同提交。第三批必须与第二批数据库结构、历史迁移一致。

```bash
lab issue 2
lab upgrade
lab accept
# 在此处换到第三个已核对的干净版本
lab issue 3
lab outage
lab recover
lab status
```

`outage` 限第二批已签收的演练机，先安装第三批，核对候选镜像、项目、端口和完整容器 ID 后停止该 Web。确认健康失败后撤销升级，重启第二批并复核原交付证明，最后取消公司第三批订单。该命令会造成测试站短暂不可用。正式环境结构已变化时禁止直接回退数据库。

`drill` 可独立执行禁网恢复与 SQL 校验。`recover` 进一步对全新的恢复卷建立短时私网及最小权限账号，在另一组容器中启动同版 Web 与 API，用 18081 验证原件和财务记录，然后清理临时服务并复验 18080。保留原校库、加密备份、恢复卷和回执。反复执行会增加磁盘使用量。演练机不能代替校方公网证书、微信真机、跨物理主机容灾和生产环境验收。
