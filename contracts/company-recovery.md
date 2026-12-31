# 公司运营中心 · 异机灾备与切换演练

公司侧灾备覆盖运营 SQLite 台账。V9 公司程序使用 V7 库结构。恢复至独立目录，验收后由授权人员切换。工具不联网、不调整域名、不启停任何服务。学校 MySQL 数据和票据由校方独立备份。仅将员工管理入口从 SSH 隧道切换到受控私网时，复用原库和凭据，无需恢复或重发密钥。

## 先明确恢复范围

- 使用 Node.js 24 或 26 和支持 V7 公司库的运营程序包，执行 `node scripts/company-recovery.mjs --help` 查看参数。导出适用于已有客服表的 V6、V7 公司库。更早版本请先按[公司部署与恢复](company-deployment.md)在隔离目录迁移。
- 独立保管原授权签发私钥、解密口令、灾备密钥、安装包及配置。数据库快照含商业台账、员工口令摘要和客户沟通内容。禁止将任一密钥、员工口令文件或明文快照放入传输介质。
- 提前建立独立的数据库、临时工作、密钥、加密归档和传输目录。所有路径用程序包外的绝对路径，目录之间不可嵌套，不允许链接。Linux 目录权限 0700，文件 0600 或 0400。Windows 先将 ACL 限制给受控服务身份。工作目录和恢复目的地所在的父目录必须受限并使用加密存储。工作目录会短暂保存明文 SQLite 快照，正常退出后清除。意外断电后先隔离并核对残留的 `company-dr-*` 目录。
- 目标机器应具备容纳加密包、临时明文、恢复候选副本和 SQLite 工作空间的容量。演练时阻断对外业务网络。请按实际磁盘与数据库大小预估用时，安排互斥任务与失败告警。

## 在源机导出

下面的路径仅作示例。首次建立独立的 32 字节灾备密钥，并由获授权的密钥保管人通过独立渠道交到灾备机。日常备份复用已有密钥，不能用 MFA 密钥、签发私钥或学校密钥替代。轮换时保留旧版对应的灾备密钥，先演练再下线旧密钥。

```sh
umask 077
node scripts/company-recovery.mjs keygen --vault-key /vault/company/recovery.bin
```

导出复用日常备份的 SQLite 一致性快照和外键检查。尽量避开批量变更，最终切换前必须停止原端写入、结清在途处理并再次导出。新脚本不修改原来的定时任务。若需定期发送加密副本，独立调度以下导出与校验命令，文件名每次唯一。

```sh
node scripts/company-recovery.mjs export \
  --data /srv/smartoa-company/data --work /srv/smartoa-company/stage \
  --vault-key /vault/company/recovery.bin --out /backup/sealed/company-001.co
```

成功输出 JSON 回执。将 `sha256`、`recoveryPoint`、`records`、完成时间、版本及密钥编号另存到独立受控台账。每个包使用独立随机数和 AES-256-GCM，恢复点、明文长度和内容摘要纳入认证。异常退出遗留的文件没有成功回执，禁止使用。

## 经已批准的挂载或介质传递

先核实挂载身份、目标机器、可用容量和权限。以下命令只需要加密包和独立记录的摘要。将变量 `SAVED_SHA256` 设为原回执里的 64 位小写十六进制摘要。目标文件不能已存在。复制过程中核对摘要，写盘后重新读取，回执通过方可交接。传输步骤不会解密数据。

```sh
node scripts/company-recovery.mjs transfer \
  --source /backup/sealed/company-001.co --sha256 "$SAVED_SHA256" \
  --out /mnt/company-dr/received/company-001.co
```

独立保管源端与接收端回执。异机挂载点名称可能不同，接收方应从独立渠道取回摘要。对账失败、介质中断或挂载异常时保留源副本，换新文件名重试。演练结束前禁止删除源库或覆盖旧包。

## 在恢复机验收

以下示例采用 24 小时的样例恢复点上限。请按双方约定调整 `--max-age-hours`。省略时不检查最大年龄。回执的 `recoveryPoint` 使用 UTC 的快照开始时间，`ageAtStartMs` 表示执行验证或恢复时的快照年龄。请先核对双方时钟。

```sh
node scripts/company-recovery.mjs verify \
  --source /mnt/company-dr/received/company-001.co --sha256 "$SAVED_SHA256" \
  --vault-key /vault/company/recovery.bin --work /srv/standby/stage --max-age-hours 24
```

核验归档认证、内容摘要、完整性、外键和授权及月结原件摘要。确认摘要和业务记录数与源端一致。按[实名账号说明](company-operations.md)准备重新核定的员工目录和独立初始口令。恢复命令再次验证介质、原签发身份和每份授权的签名，执行原系统的恢复逻辑。候选库只在复核通过后才发布。

```sh
node scripts/company-recovery.mjs restore \
  --source /mnt/company-dr/received/company-001.co --sha256 "$SAVED_SHA256" \
  --vault-key /vault/company/recovery.bin --work /srv/standby/stage --max-age-hours 24 \
  --data /srv/standby/recovered-001 --key /vault/company/issuer.pem \
  --pass-file /vault/company/issuer.pass --passwords /vault/company/new-staff.json
```

`--data` 必须是全新目录，已有空目录也被拒绝。校验失败时不接管。不自动签发新授权，不重发消息或补做支付。请核对恢复前后客户、合同、授权、实收、月结、AI 调用、工单和公开对话数。核实原授权文件、收款参考与已结单评价。

## 切换及回退

1. 旧动态码绑定与待激活记录清除，员工需修改初始口令。重新在受控目录生成独立 MFA 保护密钥，通过 `company-server.mjs enroll` 为每人发放单独激活码。完成身份验证和最小范围检查。旧运维、客服和模型密钥停用，未完成的签发申请过期。启用每所学校前分别核实新凭据和维护窗口。
2. 逐校核对恢复点之后的订单、收款、签发、月结摘要、模型调用、工单、现场版本及企业微信实际发送情况。人工确认在途升级和状态未知的消息。收到过付款或授权的交易严禁直接重做。
3. 学校侧配合按源码仓库 `contracts/school-operations.md` 内「异地加密副本」步骤，使用独立校码、学校备份密钥和 `node scripts/school-replica.mjs`。学校在隔离空库验证 SQL、附件、审批、档案、授权和余额。公司恢复不会覆盖学校库。两侧恢复点有差异时先暂停增量签发，核对原件和账单后再继续。
4. 经授权切换时先隔离旧主机，避免两台同时签发或计费。依次验收 MFA 登录、学校范围、HTTPS、网关、工单、监控和备份，再放行真实流量。若新机尚未接收写入，可保留证据后按批准流程切回。若已写入，先停写、核对两端增量和对账差异，严禁直接回退旧库。
5. 留存恢复点和切换全过程起止时间。脚本的 `elapsedMs` 只表示单步耗时。恢复时间目标应覆盖通知、介质交接、恢复、业务核验和校方确认。此方案采用整库快照，尚未提供按时间点恢复或自动主备切换。

## 离线复跑

在源码仓库运行 `node --test scripts/company-recovery.test.mjs`。使用临时双目录模拟源机与恢复机，含独立介质、密钥保管区、合成签约授权、实收、客服及 MFA 记录。验证损坏、截断、错误密钥、签发身份不符、过期、目录覆盖和旧接入拒绝。真实跨主机传输、断网和切换窗口仍需在获授权的现场验收。
