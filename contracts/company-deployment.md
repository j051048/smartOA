# 知行校园公司运营中心 · 独立部署与恢复

V9 交付工具配合运营库 V7 使用。启用[按学校生成专属交付包](company-school-package.md)时，管理服务增加只读发行库和独立发行公钥路径，并核对大文件流式下载所需的代理配置。发行私钥不进入管理站。只需旧版下载交付单功能时，可以不配置发行库。

**学校版本含补丁号时先核对工具。** 现有 V9 文件名和 V7 库结构不足以判断工具是否接受 `1.0.0-rc.4.1`。仓库 `output/公司网关Coolify/` 中原有的 V9 完整 ZIP 和 SSH 四场景 ZIP 使用旧版本校验。办理该版交付或心跳前，从已验收的目标源码构建公司前端，并用 `scripts/company-pack.ps1` 分别制作公司包和带 `-SchoolTools` 的校方工具包，或使用已核验兼容的同版制品。按校验收实际版本和完整提交，禁止截短补丁号。单纯更新校方 Web 和 API 时，保持已兼容的网关及运营库不变。

本页的 systemd 与 Nginx 命令用于独立主机。已有 Coolify 代理的服务器不要再起一个全局 443 监听。个人服务器首次联调按[SSH 试跑流程](company-coolify.md)操作，正式员工通过私网访问按源码中的[生产部署指南](../正式生产环境部署说明指南.md)安排。切换入口时复用同一份运营库、签发身份和 MFA 保护密钥，不重复建库，不同时启动两个管理进程。

持久库管理服务要求[员工多因素认证](company-mfa.md)。由 V1 至 V6 迁入 V7 时使用全新数据目录恢复，重新核定人员和学校范围，再签发独立激活码。参照[异机灾备手册](company-recovery.md)完成加密传递和异机核验。运营确认客户隔离后，使用[独立验收校探针](company-gateway-probe.md)核对网关协议，学校实际调用通过学校 API 单独验收。

V6 新增[校方工单、维护确认与经营数据](company-service.md)。升级、恢复前先停止企业微信定时任务、暂停对外接入并排空在途请求。替换运维域名的代理模板，核验独立自助入口。恢复后按校重签客服密钥，确认旧窗口已失效，再根据[企业微信说明](company-wecom.md)核对接收范围、待发送与状态不明的告警。公司备份含客户沟通内容、评价、授权与摘要记录，须与账务数据一起受控保管。

V5 增加独立[运维入口](company-remote.md)，只使用公司签发公钥。恢复前暂停学校端运维任务和公司接入，等待在途变更结束。恢复会吊销全部学校运维密钥、取消未开工授权，将未确认的运行任务转入现场核查。核对实际版本和备份后按校重新接入。

如需开通模型服务，请另按[公司 AI 网关](company-ai-gateway.md)部署受限推理入口。管理站与推理入口使用独立域名和监听端口。停写、升级或恢复前同时停收模型请求并等待在途调用结束。恢复会停用校方密钥并释放快照中的在途预扣，须对齐原流水、校方余额和供应商用量后重新签发。

本手册面向公司运维。管理服务使用单机 SQLite，在同一台 Linux 主机运行一个管理进程和 Nginx。按需启用的网关和运维服务各自使用单独进程。管理域名仅对公司受控员工网络开放。学校数据库和学校管理员凭据均无需提供。环境变更、服务启停和正式域名发布由授权运维人员在批准的维护窗口执行。

## 部署前核对

1. 从公司离线包解压到只读的版本目录，让 `/opt/smartoa-company/current` 指向已验收的应用版本。不要把数据目录放进版本目录。确认服务固定搜索路径内的 Node.js 为 24 或 26，系统支持 systemd 的 `LoadCredential` 和 `CREDENTIALS_DIRECTORY`。准备无交互登录权限的专用账号和同名组 `smartoa-company`。
2. 预备以下独立路径。目录和文件均使用实际路径，数据、备份和密钥路径不可经过符号链接。应用版本文件由运维账号管理，服务账号只读。数据及备份分别使用加密介质，禁止多人共享或放在学校发布目录。

| 路径 | 归属及用途 |
| --- | --- |
| `/srv/smartoa-company` | 服务账号管理，权限 0700。首次初始化前不要创建子目录 `data`。 |
| `/srv/smartoa-backup` | 服务账号可写，权限 0700。另行安排加密异机保管和容量监测。 |
| `/etc/smartoa-signing/issuer.pem` | 运维保管的加密授权私钥，权限 0600。与安装包签名密钥独立。 |
| `/etc/smartoa-secrets/sign-pass` | 单独保管的签发口令，权限 0600。 |
| `/etc/smartoa-secrets/mfa-key` | 使用公司命令 mfa-key 生成的 32 字节独立保护密钥，权限 0600。 |
| `/etc/smartoa-tls/fullchain.pem` 和 `privkey.pem` | 为正式公司域名签发的证书链及私钥，私钥仅供 Nginx 使用。 |

3. 先核对[实名账号和签发说明](company-operations.md)。为首次开通或从旧版升级准备受限的 UTF-8 初始员工文件，至少含一名经授权的实名管理员。不要把口令写进命令、日志、版本包、工单或代理配置。首次开通可通过一次性 systemd 任务把私钥、口令及员工文件作为只读凭据交给服务账号，运行后移走初始口令文件。常驻管理服务通过 systemd 独立接收签发私钥、签发口令和动态码保护密钥。初始化后请先为实名员工执行个人激活流程。
4. 使用应用包中的 `deploy/company` 模板。复制一套待审查的配置到运维专用目录，在 `smartoa-company.service` 和 `nginx.conf` 同时替换 `ops.example.edu` 为真实公司域名，不附带端口或路径。示例域名不能用于验收。若调整数据目录，必须同步更改两个服务的启动参数、挂载依赖和读写路径。保持 Node 只监听本机 `127.0.0.1:17809`。代理保留浏览器的 Origin，向后端传递经校验的 Host 和固定的 `X-Forwarded-Proto https`。禁止把 17809 暴露到局域网或公网。

## 初次建库

以下片段在应用版本根目录运行。只用于全新公司库。将 `BOOTSTRAP` 设为 root 可读的初始员工文件绝对路径，文件内容遵循[员工配置格式](company-operations.md)。已有公司库按后面的升级步骤办理。一次性任务在 systemd 的私有凭据目录中读取文件，例中使用系统级服务的标准凭据目录。

```sh
unit=smartoa-company-init.service
creds="/run/credentials/$unit"
systemd-run --unit="$unit" --wait --collect --pipe \
  -p User=smartoa-company -p Group=smartoa-company -p UMask=0077 \
  -p LoadCredential=issuer.pem:/etc/smartoa-signing/issuer.pem \
  -p LoadCredential=sign-pass:/etc/smartoa-secrets/sign-pass \
  -p "LoadCredential=staff.json:$BOOTSTRAP" \
  /usr/bin/node /opt/smartoa-company/current/scripts/company-server.mjs init \
  --data /srv/smartoa-company/data --key "$creds/issuer.pem" \
  --pass-file "$creds/sign-pass" --passwords "$creds/staff.json"
```

## 验证、上线与巡检

在应用版本根目录运行第一条命令可离线核对原始模板，不连接网络。第二条命令读取已调整的配置目录。将 `CONFIG` 设为运维专用目录，里面放置三份 systemd 模板和同一套 Nginx 站点配置。静态比对只检查关键设置，仍需在目标主机上验证 systemd 和 Nginx 解析结果。`deploy/company/check.mjs` 要求标准 HTTPS 根域名，不接受显式的非默认端口。SSH 回环和私网 8443 应按各自指南验收，禁止为通过此工具改动原代理。

```sh
node deploy/company/check.mjs
node deploy/company/check.mjs --config-dir "$CONFIG"
systemd-analyze verify "$CONFIG/smartoa-company.service" "$CONFIG/smartoa-company-backup.service" "$CONFIG/smartoa-company-backup.timer"
```

1. 核准后把三份 systemd 文件安装到系统服务目录。将站点配置接入 Nginx 的 http 配置块，在开放员工访问前运行 `nginx -t`。为公司使用独立虚拟主机和访问控制，禁止上游保留带查询参数的请求日志。应用只接收同源请求，最大冻结账单为 32 MiB。
2. 经批准后重新载入服务配置，启动 `smartoa-company.service` 和 `smartoa-company-backup.timer`，启用已验证的 HTTPS 站点。核对 Node 只监听本机、域名和证书匹配、服务在预期时间内启动且无重复实例。
3. 在已获批准的员工网络设置 `SITE` 为部署时配置的 HTTPS 根地址，执行下列显式联网检查。工具检查公司库健康、未登录访问隔离、HSTS 和登录页，不发送登录凭据，不跟随重定向。内部 CA 可通过受信的 `NODE_EXTRA_CA_CERTS` 指定，不关闭证书校验。失败时退出码为 1，可由公司现有监控接收。

```sh
node deploy/company/check.mjs --config-dir "$CONFIG" --site "$SITE"
systemctl status smartoa-company.service
systemctl list-timers smartoa-company-backup.timer
```

4. 使用不同员工验证授权范围、停用后会话失效、申请与复核分离、收款核对及售后隔离。涉及试签时使用隔离数据库、独立临时密钥和合成学校，避免在正式台账制造订单。匿名检查不代表已办理真实业务。

## 定时备份与恢复

备份计时器按北京时间每日 02 时 15 分触发，主机关机错过时启用补跑。备份服务只读访问公司库，无需签发私钥，调用与手动备份相同的 SQLite 一致性检查。每次使用不同文件名，产生 `.sqlite` 和对应的 `.json` 回执。只把回执完整、摘要一致且任务成功的备份计为有效恢复点。失败时可能留下没有回执的不完整文件。监测失败退出、24 小时加容差内无有效快照、可用空间不足、服务异常和证书到期。模板不自动删除旧备份或向外部发送通知。

将有效备份和独立保存的摘要交由不同保管渠道，回执与备份放在同一目录不能独立证明完整性。备份文件包含客户和签发业务数据，文件本身未加密。确认备份介质和异机传输链路均已加密。签发私钥及口令另行保管，恢复前确认与原库匹配。

仅在隔离的全新目标目录恢复。按[恢复命令](company-operations.md)传入原备份、独立留存的 SHA-256、原签发密钥及受控员工文件。可沿用一次性任务的凭据加载方式，把 `init` 改成 `restore`，补充 `--source` 和 `--sha256`，`--data` 改为全新目标。原目录必须保留。还原后核对员工权限、学校、合同、授权、审批、订单、实收、月结及备份点后的所有增量差异。未核清前冻结签发及核收。

## 升级和回退

1. 先冻结写入，暂停备份计时器，待当前任务完成后停止原服务。用原版本制作并核实备份，记录原版本、目录和恢复点。
2. 每个新版本放进独立目录。V1 至 V6 升级到公司库结构 7 时，按上节用新版恢复至全新数据目录，重新核定实名账号和客户授权，旧的共用口令不再分发。核对原始签发文件、合同、收款和已登记版本。新版服务拒绝直接打开旧库。同一公司库在同一主机上各运行一个管理实例、推理实例和运维接入实例。
3. 已验证兼容后再切换应用版本和数据目录，保持备份任务读取同一数据目录，复核健康、登录、审批、交付及备份结果。确认后恢复计时器和业务写入。
4. 无新增业务且原目录未改变时，可在停写窗口切回保留的原版本及原数据目录。若已发生新业务或数据库结构变化，保留新库和全部凭据，在另一隔离目录用匹配版本恢复对应快照，先核清增量并获得切换确认。禁止复制旧库覆盖当前数据，禁止用旧程序直接打开升级后的库。

Windows 可依照[运营中心手册](company-operations.md)使用盘符绝对路径和受限 ACL，在本机启动并用 `node deploy/company/backup.mjs --data "$DataDir" --out-dir "$BackupDir"` 运行同一备份任务。Windows 本机模式省略 `--origin`，不通过公网转发。此处 systemd 与 Nginx 模板只面向 Linux，现场证书、服务加载、真实定时调度及异机恢复均需另行验收。
