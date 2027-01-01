# 单校离线安装、升级和回退

V9 交付工具支持按学校生成交付包（公司端操作见源码中的 `contracts/company-school-package.md`），本页说明底层签名发行与版本控制。使用商业交付单的学校，准备好签名发行包后按[商业交付与学校验收](commercial-delivery.md)生成交付单和部署证明。安装、升级、验真和回退沿用本手册的流程。带交付单的任务请用原单续办。

[交付工具](../scripts/school-release.mjs)适用于 Linux x86-64 容器，兼容 Windows 上的本机 Linux 容器引擎。要求 Node.js 22 或 24、Docker 和 Compose v2，数据库为单校专用 MySQL 8.4。使用前准备独立的 Docker 网络、数据库、数据库 CA、可信 HTTPS 入口和异地备份。参见[容器交付](container-deployment.md)与[数据库迁移](schema-migrations.md)。

每个学校使用独立项目名 `school-校码` 和独立目录。下面以校码 `zx01` 为例，命令按 POSIX Shell 书写。Windows 传入对应的绝对路径，保留同一套 Node 子命令。配置、密钥、安装目录、来包目录分别存放，均置于源代码目录外。路径不要含上级跳转、符号链接或目录连接。

## 1. 公司侧制作

**先检查整条工具链。** 旧学校工具 V9、V10 和公司侧 V9、SSH 试跑包内部分版本校验只识别单段 RC 编号。可先做[补丁号格式检查](rc4.1-delivery.md#离线确认工具能识别补丁号)。RC4.1 使用与目标应用兼容的签发、验收及回退工具，保留对应摘要。出包前确认该校原版本仍能回退，不能手改签名文件、版本号或校码。

日常多校发版可在受控构建机复用 PaddlePaddle、OCR 模型和字体所在的层。四个应用镜像仍要对应同一提交，按校分别签名。`school-issue.mjs --build` 可在签发时构建，下面的 `school-release.mjs pack` 只导出已有镜像。`--with-mysql` 是新装签发时的可选项。完整源码中的[OCR 镜像手册](linux-ocr-image.md)说明怎样验证成品以及何时需要重建依赖。

交付签名与商业授权签名使用不同的 Ed25519 密钥。交付私钥只在签发端离线保存，禁止放到学校、仓库、镜像或 CI 日志。下面的 keys 命令只在首次使用时执行。生成的 PEM 私钥未加密，应放在受保护的加密存储中，Linux 文件权限仅限所有者读写，Windows 上先限制所在目录 ACL。将公钥及工具输出的校验指纹经独立可信渠道交给学校。

```sh
node scripts/school-release.mjs keys --private /vault/delivery.pem --public /vault/delivery.pub
```

从干净、已提交的发布源码构建四个镜像。构建用 env 文件只填写[模板](../deploy/school.env.example)中 Compose 解析必需的合成值，无需提供校方真实凭据。以完整 Git 提交标识作为镜像标签和前后端构建标识。正式发出前，在构建环境按[容器交付](container-deployment.md)完成镜像联调。

```sh
node scripts/release-baseline.mjs --clean
export CAMPUS_BUILD_REVISION="$(git rev-parse HEAD)"
export CAMPUS_RELEASE="$CAMPUS_BUILD_REVISION"
docker compose -p school-zx01 --env-file /secure/build.env -f deploy/compose.school.yml --profile '*' build api web migrate backup
node scripts/school-release.mjs pack --school zx01 --sequence 41 --private /vault/delivery.pem --bundle /out/zx01-41
```

每次签发为本校选取严格递增的整数序号。pack 只导出本机对应标签的四个镜像，记录镜像 ID，加入两份现有 Compose 模板、可选授权公钥挂载模板和版本基线。签名清单覆盖校码、序号、版本、提交、迁移版本和所有交付文件摘要。交付目录须全新，验证时拒绝多余文件。清单、签名、镜像和模板需按原始字节传输。

## 2. 学校准备和预检

独立获取受信版本的 `scripts/school-release.mjs` 及其同目录的 `scripts/version-check.mjs`，例如放置于 `/opt/smartoa-tools/scripts`。不要执行来包内的程序或以随包密钥替代受信公钥。先核验交付公钥文件 SHA-256 与公司通过独立渠道提供的指纹一致。verify 不需要 Docker。

```sh
tool=/opt/smartoa-tools/scripts/school-release.mjs
pub=/secure-trust/delivery.pub
node "$tool" verify --school zx01 --public "$pub" --bundle /incoming/zx01-41
```

准备仅运维账号可读的 `/secure/zx01`，采用两份 Compose 环境文件，每行一个 CAMPUS_ 变量。一次性任务和常驻服务沿用 [Compose 模板](../deploy/compose.school.yml) 中的按服务变量白名单。

| 文件 | 必要内容 |
| --- | --- |
| runtime.env | 校码、数据库地址与端口、业务账号、备份账号与加密密钥、独立网络名、宿主机 CA 路径 `CAMPUS_DB_CA_FILE`、回环地址 Web 端口和可选功能参数。使用学校模式，数据库证书和主机名校验强制启用。 |
| jobs.env | 数据库管理员、账户来源及迁移账号所需的 `CAMPUS_SCHOOL_DB_ADMIN_*`、`CAMPUS_SCHOOL_DB_ACCOUNT_HOST` 与 `CAMPUS_SCHOOL_MIGRATION_*`。首次建校另加学校名、管理员账号和姓名、初始口令、可选食堂。参考[环境模板](../deploy/school.env.example)末尾。 |

如需在校方导入商业授权文件，在 runtime.env 添加 `CAMPUS_LICENSE_PUBLIC_KEY_FILE=/secure/zx01/license.pub`。这里填写**宿主机绝对路径**，验证后仅挂载单个独立 Ed25519 PEM 公钥供 API 读取，容器内路径为 `/run/secrets/campus-license-public`。确保容器非特权用户可以只读访问该公钥和数据库 CA。私钥、混合 PEM、重复使用交付密钥均会被拒绝。未启用时删去此项。

签名发行包不包含学校专属模型密钥。开通 AI 时由校方运维在受控的 `runtime.env` 配置 `CAMPUS_AI_ENABLED=1`、`CAMPUS_COMPANY_AI_URL`、`CAMPUS_COMPANY_AI_KEY` 和核准的 `CAMPUS_AI_SCENES`。沿用模板按服务分发，仅常驻 API 接收网关凭据。不要填供应商密钥或把整份文件传给单次任务。校方另按[商业授权](commercial.md)核对当月套餐。升级前后分别核对授权验签公钥、网关配置和已发布场景，不能靠重新安装或再次签发解决配置问题。

```sh
run_school() {
  node "$tool" "$@" --school zx01 --public "$pub" --root /srv/zx01 --config /secure/zx01
}
run_school install --bundle /incoming/zx01-41
```

未加 `--apply` 时只核验与预检，不启动容器或改库。配置预检需能访问本机 Docker 和已建立的专用网络。它不证明数据库口令和业务数据正确。工具检查安装目录空间，`copyBytes` 表示需复制的文件字节数。另行检查 Docker 存储空间、校码、构建标识、目标结构、维护窗口和备份恢复演练，保留前后版本完整文件。不得并行运行同校其他交付或迁移任务。

## 3. 安装及存量登记

```sh
run_school install --bundle /incoming/zx01-41 --apply --confirm zx01
```

首次安装仅用于空库。工具加载并检查镜像 ID，依次准备账号、规划并应用迁移、检查历史、激活并审计授权、初始化学校，再用常驻配置启动 API、Web 和备份。启动禁止构建及拉取外部镜像。容器就绪并通过[双端发布比对](../scripts/version-check.mjs)后才切换 `state.json` 中的当前版本。重复执行已生效的同一包只返回 `already_current`，不再初始化或重发数据。首次开通后按[开校指南](school-onboarding.md)完成首登改密及首笔业务复核，将一次性凭据撤离常驻环境。

已有使用相同 Compose 项目命名及镜像标签的学校，先用已运行版本对应的签名包执行 `run_school adopt --bundle /incoming/zx01-41`，检查后追加 `--apply --confirm zx01`。登记前要逐一核对现有镜像 ID、迁移历史、权限和实际版本。未统一项目名或未跟踪迁移历史的旧站点，先按[旧校接管步骤](container-deployment.md#旧校升级和回退)处理，禁止对已有业务数据执行 install。

## 4. 升级与撤回

在校方同意的维护窗口内暂停对外写入，验证异机恢复和最近增量。妥善保存上版镜像、加密备份及独立对账记录。下列升级会停止原服务，先由旧版本生成并验真备份，确认成功后才迁移结构、补齐并核对授权、启动新版。镜像健康或前后端版本校验失败会保留检查点和最后通过的版本指针。指针未切换时实际服务可能已停止，维持维护窗口直到重新核验通过。

```sh
run_school upgrade --bundle /incoming/zx01-42
run_school upgrade --bundle /incoming/zx01-42 --apply --confirm zx01
```

- 中断后检查 `state.json` 的 pending 字段、实际数据库历史、容器状态与备份记录。确认安全后对同一命令加 `--resume`，已完成检查点会被跳过。操作结果不明时先按[中断处置](schema-migrations.md)人工复核，禁止手改历史表。强制中断遗留的 `.operation` 锁只能由运维人员确认进程已退出、无其他交付任务后处理。
- 正常回退只允许回到上一份已验证且全部迁移摘要相同的版本。先执行 `run_school rollback`，确认后执行 `run_school rollback --apply --confirm zx01`。回退同样停写、备份、验真、检查数据库及权限，保留已经达到的最高交付序号。下一次升级使用更高序号。
- 如果升级中断并且迁移结构不变，可先预检 `run_school rollback --cancel-upgrade`，确认后追加 `--apply --confirm zx01` 撤销这次未完成的切换。若撤销本身中断，续办命令使用 `run_school rollback --apply --confirm zx01 --resume`。
- 迁移数量或摘要变化时，工具拒绝原库降级。通过[独立恢复流程](school-operations.md)在隔离实例恢复旧版本所对应的备份，用旧版核验数据，并核对恢复点后新增的报账与支付、授权、充值订单、积分流水和月结记录。核清后由校方确认切换。工具不会删除数据库、覆盖原库或清除备份卷。

## 5. 无 Docker 的离线验收

```sh
node --test scripts/school-release.test.mjs
node "$tool" install --school zx01 --public "$pub" --root /srv/drill-zx01 --bundle /incoming/zx01-41 --files-only --apply --confirm zx01
```

`--files-only` 使用独立演练目录，可对已签名包执行真实验签、文件安装、升级和同结构回退，结果为 `files_switched`。演练目录无法混作正式安装目录。自动化测试仅在临时目录生成测试密钥，调用真实签名、摘要和文件切换代码。镜像文件为合成样本，Docker 命令、Compose 配置响应及启动结果由适配器模拟。真实镜像构建、离线导入、网络、证书与学校现场切换仍需在有容器引擎的隔离主机复验。
