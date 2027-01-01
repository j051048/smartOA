# 跨主机离线灾备验收

`scripts/lab-dr.mjs` 验证一台没有源站配置的 Ubuntu 主机能否仅凭离线发行包和加密快照恢复已签收的演练校，并重现原报账和归档证据。日常验收使用两个独立的 WSL 发行版和两个 Docker 引擎。同一台 Windows 主机上的两套 WSL 共享物理硬件，不能据此承诺机房灾难下的恢复时间。需要实体验收时，可在两台独立 Ubuntu 主机按下列步骤复演。

仅支持自动生成的「隔离验收学校」。正式客户数据沿用[单校加密备份与隔离恢复](school-operations.md)和客户批准的灾备流程。Windows 本地试点的 DPAPI 备份不适用于此演练。本工具不会替换生产库、切换 DNS 或恢复外发服务。

## 恢复时的 OCR 依赖

恢复机按本轮已签发的完整 API 镜像恢复，保留校码和版本核对，不需要从软件源重装 PaddlePaddle、模型或字体。演练回执中的历史档案校验只证明封存内容一致。新版本的合成中文 PDF 和实际识别另按[OCR 成品检查](linux-ocr-image.md)验证。RC4.1 的[双 WSL 冷构建限制](linux-release-lab.md)会影响本批演练校的准备，不能混用其他批次的校码或回执。

## 演练条件

- 源机 SmartOA-Lab2404 已办结首批或第二批交付并保留试办基线。若演练了第三批故障，先回退至已签收的第二批。执行时须在试办授权所在月份，跨月应新开本轮演练校。
- 目标机 SmartOA-DR2404 的 Docker 引擎独立，启动前没有运行或已停止的容器，回环端口 18081 空闲。允许保留历史恢复卷。拒绝同一引擎、已有源站目录和不同内容的同标签镜像。
- 两端均为 Ubuntu 24.04 x86_64，root 执行，已安装支持内置 SQLite 的 Node.js 22.13+ 或 24、Python 3（档案 ZIP 核验）、OpenSSL 和原生 Docker。使用本机 `/var/run/docker.sock` 与 `/var/lib/docker`。WSL 中须关闭这两个发行版的 Docker Desktop 集成。物理机不受发行版名称限制。
- 在两端各自受信任的项目根目录运行，可信脚本的迁移清单须与已签收版本一致。目标无需公司私钥、源站环境文件、源库连接、Compose 项目或预装学校镜像。
- 两端同一轮设置相同的 `SMARTOA_LAB_RUN`，值为本轮已签收测试学校对应的 12 位小写十六进制编号。此变量不设置时才使用旧版固定测试校 `schooltest`。命令中的 `--confirm schooltest` 是演练开关，无论学校编号为何都保持不变。
- 交换目录 `D` 用新建的空目录绝对路径，不带尾部斜杠，不放日志。预留空间用于完整签名发行包、密文和目标机临时副本、镜像与数据库。大文件使用支持该文件大小的文件系统。两端可使用不同路径。

## 四步离线复演

下面以 `D=/mnt/transfer/round-01` 为例。两端分别设置好 `D` 和演练编号，再按顺序执行。使用移动介质时只复制本节列出的文件，目录内不执行任何程序。请求和包的两个 SHA-256 指纹各经独立可信渠道传递，也可由受信任的本地总控直接读取命令的标准输出。

1. 目标机生成一次性请求。在介质或源机交换目录放入 `request.json`，将终端返回的 `requestSha256` 交给源机。

   ```bash
   node scripts/lab-dr.mjs prepare --dir "$D" --confirm schooltest
   ```

2. 源机把收到的指纹设为 `REQUEST_SHA256`。执行成功后保留 `request.json`，把新增的 `bundle/`、`snapshot.campus`、`capsule.json` 一起交给目标机。单独交付输出的 `packageSha256`。

   ```bash
   node scripts/lab-dr.mjs export --dir "$D" --confirm schooltest --request "$REQUEST_SHA256"
   ```

3. 目标机把密封包指纹设为 `PACKAGE_SHA256`。成功时输出 `second_engine_restored`。将新增的 `receipt.json` 送回源机原交换目录。

   ```bash
   node scripts/lab-dr.mjs restore --dir "$D" --confirm schooltest --package "$PACKAGE_SHA256"
   ```

4. 源机验证回执与原站。仅当输出 `second_engine_verified` 及退出码 0 时，该轮跨引擎验收通过。

   ```bash
   node scripts/lab-dr.mjs verify --dir "$D" --confirm schooltest
   ```

## 通过标准与保留范围

1. 源机核对演练标识、发行签名、学校和公司两侧的交付回执、实际运行镜像及试办基线。只用原只读备份账号和独立随机备份密钥生成本轮新快照，断网复验密文。常规备份目录、原备份密钥、数据库账号密码和公司私钥不进入交换目录。
2. 目标机通过自身一次性私钥打开密封包，取得本次快照密钥及演练用测试账号。包内绑定请求、源与目标引擎摘要、签名版本和快照指纹。复制到目标机私有目录重新验签后，仅载入恢复需要的 backup、API 和 Web 镜像。四个发行镜像文件均参与验签。
3. 恢复任务强制 `--network none`，只读挂载加密备份，在随机新卷初始化数据库。不向恢复任务提供原站地址、数据库用户或密码。校验 SQL 摘要、上传原件和业务对象清单。随后用临时 CA、独立最小权限账号和内部网络启动数据库及 API，关闭 AI。仅 Web 绑定 `127.0.0.1:18081`，复用已有试办校验，逐项比对授权、报账、原件、档案清单和业务基线。
4. 关闭本轮临时服务、移除本轮网络并复查恢复卷后签署回执。源机校验目标签名、请求、密封包、版本、备份和业务摘要，再次核对原站，写入学校目录的 `receipts/dr-<请求编号>.json`。成功后目标端删除临时封装和签字私钥。主机私有状态保存在各自的 `/srv/smartoa-dr/<请求编号>/`，不能作为交换目录。
5. 回执含 `sourceEngine`、`targetEngine`、`sequence`、`schema`、`backup`、`hash`、`digest`、`manifest`、`bytes`、`volume` 等。引擎摘要应不同，业务摘要必须一致。`elapsedMs` 从目标收到密封包开始计算，含验签、镜像导入、恢复、业务核验和临时服务清理，不含源端打包、运输、环境准备和业务切换。真实 RTO、RPO 需要另测。
6. 目标恢复卷含数据库内容，按敏感数据管理。默认保留供复查，不自动覆盖或删除旧卷。验收完成后按本轮回执核对卷名、标签、所有者和使用情况，再按授权清理交换介质与目标数据。失败时保留诊断信息，核对命令输出中的阶段、遗留锁和带本轮标签的资源。不得用全局清理、复制源站配置或暴露数据库端口来重试。新一轮应使用新的空交换目录和新请求。

离线回归命令为 `node --test scripts/lab-dr.test.mjs scripts/lab-recovery.test.mjs`。它使用临时演练签名包和模拟 Docker 命令，不连接真实数据库。
