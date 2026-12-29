# Windows 试点数据库备份和恢复

本机使用 **PowerShell 7.2 以上、项目内的 MySQL 8.4 以及当前 Windows 账户的 DPAPI**。业务表、视图、审批、预算、档案、上传原件、预审结果等随 `campus_office` 一起备份。脚本不备份 MySQL 系统账户、启动配置、程序包、OCR 模型、校方微信密钥或外部存储。上线前需单独准备对应版本的安装包、迁移脚本和受控的配置恢复渠道。

## 1. 执行备份

在项目根目录打开 PowerShell。确认本地试点 `127.0.0.1:13306` 已启动，备份期间避免迁移、发布表结构或修改视图。备份使用单事务 InnoDB 一致性快照。源库只有只读检查和逻辑导出操作。建议在低峰期及每次升级前执行。

```powershell
$copy = .\scripts\backup.ps1
$copy | ConvertTo-Json -Depth 4
.\scripts\backup-check.ps1 -BackupId $copy.BackupId
```

- `BackupId` 使用 UTC 时间加随机编号。文件为 `.local/backups/<BackupId>.dpapi`。文件名参与保护，不要改名、公开或加入 Git。
- 先检查上传内容长度、SHA-256、报账附件引用及表引擎。SQL 流在内存中压缩，DPAPI 加密后落盘，校验密文摘要后在同目录改名。新文件不会覆盖已有备份。中断留下的 `.tmp` 不能用于恢复。
- 记录成功时间、备份编号和输出中的 `DumpSHA256`。该摘要对应未压缩的完整逻辑导出。将备份和独立留存的摘要纳入学校批准的保管流程，不收集数据库口令。备份前的统计仅供核对，若同时有业务写入，统计可能早于实际快照。
- `backup-check.ps1` 只读验证备份，在内存中模拟错误编号、密文单比特损坏、非法路径和恢复目标。它不启动数据库，不能代替完整的空库恢复。

## 2. 从已有备份恢复到全新隔离实例

不要求日常数据库运行。使用原 Windows 账户和原 DPAPI 配置文件。保留本机已校验的 MySQL 安装包及运行目录。恢复前检查磁盘、内存和 `13376` 端口。目录或端口冲突时终止，不停止其他服务。

```powershell
Get-ChildItem -LiteralPath .local/backups -Filter '*.dpapi' | Select-Object BaseName,Length
$id = Read-Host '输入已批准恢复的 BackupId'
.\scripts\restore.ps1 -BackupId $id -VerifyOnly
$restored = .\scripts\restore.ps1 -BackupId $id
$restored | ConvertTo-Json -Depth 4
```

1. 先验证备份编号、路径、DPAPI 身份与密文完整性，并算出解压后的 SQL 摘要。仅验证模式到此结束。
2. 在 `.local/verification/restore/<RestoreId>/pilot/.local` 建独立目录，限制访问权限，调用 [mysql.ps1](../scripts/mysql.ps1) 启动临时实例。工具固定使用 `127.0.0.1:13376`，没有源库覆盖或自选目标参数。
3. 校验进程路径、启动时间、监听地址、端口和数据库名，确认表和视图总数为零。将备份流送入空库。只为该实例生成新数据库口令。
4. 重新检查附件与关联、中文姓名计数、报账、档案、采购及预算视图。按主键顺序再次导出全部结构和数据，要求 SHA-256 与备份内容一致。任一步失败都应中止切换，保留原库。
5. 脚本退出时只停止本次隔离实例。若 PowerShell 被强制中断，可先根据本次目录确认编号，再执行以下检查。不得拿其他演练编号代替。

```powershell
$run = Read-Host '输入本次 32 位 RestoreId'
.\scripts\mysql.ps1 -Action status -RestoreTest $run
.\scripts\mysql.ps1 -Action stop -RestoreTest $run
```

恢复实例是包含业务明文的 MySQL 数据目录。检查后按学校批准的保留期处理，不转发或提交到代码仓库。脚本不会自动删库或接入业务服务。切勿直接把隔离库接上真实微信推送、外协服务号或自动任务。

## 3. 本机实测

2026 年 12 月 29 日，在同机、原账户下完成一次日常试点库备份和两次新空库恢复。备份用时 4.89 秒，保护文件为 3,485,990 字节。首次建库、恢复、复查、重导出和停止合计 17.55 秒，第二次用时 19.83 秒。两次重导出的逻辑快照 SHA-256 完全相同。单比特损坏、编号变更、路径越界和非演练端口均被拒绝。

| 核对项目 | 源库预检 | 隔离库恢复后 |
| --- | ---: | ---: |
| 业务表 / 视图 | 91 / 6 | 91 / 6 |
| 上传份数 / 字节 | 47 / 2,115,617 | 47 / 2,115,617 |
| 报账附件引用 | 38 | 38 |
| 原件摘要、长度或引用错误 | 0 | 0 |
| 报账版本 / 档案 | 18 / 8 | 18 / 8 |
| 预算流水 | 8 | 8 |
| 含中文姓名的用户 | 13 | 13 |
| 采购记录 | 0 | 0 |

日常试点库没有采购样例，采购执行和核销数据另见[隔离业务联调](../output/采购对账联调/验收记录.md)。演练没有切换日常流量。

### 采购及积分测试库的独立恢复

以下命令只用于已有合成业务的测试库。测试备份源固定为 13316，输出至 `.local/test-backups`，使用独立的 DPAPI 保护参数。备份、校验和恢复均需带 `-WechatTest`。该开关不会更改恢复目的地，写入仍只允许全新 13376 空库。执行前确认没有其他回归或恢复任务正在使用这些实例。

```powershell
.\scripts\mysql.ps1 -Action start -WechatTest
try {
    .\scripts\reconcile-archives.ps1 -WechatTest
    $sample = .\scripts\backup.ps1 -WechatTest
    .\scripts\backup-check.ps1 -WechatTest -BackupId $sample.BackupId
    $result = .\scripts\restore.ps1 -WechatTest -BackupId $sample.BackupId
    if ($result.DumpSHA256 -cne $sample.DumpSHA256) { throw '恢复摘要不符' }
    $result.Restored
} finally {
    .\scripts\mysql.ps1 -Action stop -WechatTest
}
```

本轮隔离业务库备份用时 6.45 秒，保护文件 14,943,942 字节。恢复到独立空库用时 16.49 秒，完整逻辑导出摘要相同。374 个上传对象、165 条附件关联、63 个报账版本、51 个档案、48 笔采购、56 个批次、38 张发票、57 次智能体运行及 17 笔退款均与源库一致。单独报账预算表有 120 条分录，汇总采购事件后的预算流水视图有 246 条。

## 4. 上线前的恢复与回退条件

- 本工具适用于小规模 Windows 试点，限制压缩后 128 MiB。大库需改用经校方验证的流式备份或数据库托管快照。原环境依赖的 DPAPI 配置一旦丢失，单独复制密文不能保证恢复。异地加密副本、独立密钥托管、异机实恢复、定时任务、保留期与失败告警仍需落地。
- 由校方确认可承受数据丢失时长和服务恢复时长。当前本机 MySQL 未启用 binlog，仅能恢复到备份快照。以上演练耗时不代表生产恢复指标。
- 真实故障时先按授权暂停入口写入和异步投递，保留故障库。选定可用恢复点并对照独立保管的摘要。在新环境恢复匹配版本，复查档案、预算占用和附件，核对备份后新增业务。清理旧登录会话并核对待发消息，避免重复投递。业务负责人验收后另行批准切换。
- 切换前保留原服务版本和旧库。切换失败先隔离新写入，确认是否已产生新单据或扣减，再决定对账补录、前向修复或回退。禁止用旧快照直接覆盖已产生新业务的库。
