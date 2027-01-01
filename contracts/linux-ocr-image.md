# OCR 镜像复用与构建超时排查

适用于学校 API 的发布人员和 Coolify 运维人员。**日常更新审批、财务或 UI 时，优先复用已校验的 OCR 依赖。批量交付时，在公司构建并签发应用镜像，学校直接装包。** 这样能把大文件下载和验证尽量留在公司侧。

## 先选交付方式

| 场景 | RC4.1 可以怎么做 | 需要保留的检查 |
| --- | --- | --- |
| 私人 Coolify 或已有学校从源码升级 | 同一受信构建器启用缓存，构建上下文用仓库根目录。保留旧镜像，检查日志中哪些步骤显示 `CACHED` | 核对 API 和 Web 的完整提交、镜像 ID、健康检查与合成票据 |
| 公司给多所学校发同版应用 | 在受控构建机复用依赖层，逐校按[签名发行](school-release.md)和[学校专属出包](company-school-package.md)办理。学校导入已签发的成品镜像 | 每校独立校码、序号、签名清单、授权和配置。抽查接收端不需要现场执行 pip 或下载 OCR 模型 |
| 更换构建机、清空缓存或做全新构建验收 | 按首次构建准备依赖来源和磁盘空间。独立测试环境走[发布实验室](linux-release-lab.md)的适用范围检查 | 保存无缓存构建记录。普通部署命中缓存不能证明能从零重建 |
| 多台构建机需反复制作业务版本 | 规划将系统库、PaddlePaddle、OCR 模型和中文字体封装为公司共用基础镜像，按摘要复用 | **当前尚未拆出独立基础镜像**，没有可填写的 `OCR_BASE_IMAGE` 参数或已发布的共用镜像地址 |

OCR 随学校 API 运行。四个应用镜像仍是 API、Web、迁移、备份，配套新装再带 MySQL。复用基础层不增加校内服务，也不改变公司 AI 网关接入、计费和学校数据边界。成品包仍包含 OCR，不能据此估算离线包会变小。主机依赖安装、证书签发和获准的外部业务服务各有网络要求。

## 一次下载超时如何处理

RC4.1 首次 Coolify 构建日志中，Java 已显示 `BUILD SUCCESS`。API 的 `pip install --require-hashes` 下载 `paddlepaddle==3.3.1` 时，在约 44.3 / 194.8 MB 处出现 `files.pythonhosted.org:443 ReadTimeoutError`，退出码 2。该次命令带有 `--no-cache`。失败点在安装 Python 依赖，尚未执行后面的模型准备、中文渲染与新 API 启动。末尾清理临时容器的 `No such container` 不能解释前面的下载中断。

1. **先确认在跑的版本。** 查旧容器健康、API 和 Web 版本及实际流量。若旧服务正常且尚未切换，保留旧服务。单次下载失败无需重建数据库、重新建校、恢复库或清理所有 Docker 缓存。若已有一端切换，先按[升级与回退](rc4.1-delivery.md)核对两端。
2. **按首个失败步骤定位。** 在实际构建机检查 DNS、证书、代理、出站规则、下载稳定性、磁盘和构建超时。pip 索引与文件分发可能使用不同域名。当前 `scripts/prepare-ocr.py` 从 `paddle-model-ecology.bj.bcebos.com` 下载模型，按 `services/paddle_ocr/model_manifest.json` 校验文件。字体走系统软件源。脱敏后记录失败主机、包名、步骤和耗时。
3. **恢复依赖来源后再构建。** 普通升级取消强制无缓存，沿用受信构建器和同一目标提交。首次失败未完成的层仍可能需要重新下载。网络持续不稳时，可由公司在受控网络构建并按既有交付方式分发。更换镜像源或超时策略须经构建配置评审，保留 TLS、依赖哈希和模型摘要检查。[pip 安装校验](https://pip.pypa.io/en/stable/topics/secure-installs/)
4. **核对变量范围。** 当前 `deploy/Dockerfile.api` 没有声明 `PIP_TIMEOUT`、`PIP_INDEX_URL` 或共用 OCR 镜像构建参数。改学校运行变量无法改变此前的 pip 步骤。`CAMPUS_BUILD_REVISION` 用于标识构建。学校网关密钥、数据库密码等只交给所需的运行任务，不传入构建参数、缓存或日志。[Docker 构建变量](https://docs.docker.com/build/building/variables/) · [Coolify 环境变量](https://coolify.io/docs/applications/configuration/environment-variables)
5. **先验新镜像，再安排切换。** 能分离构建和部署时，在停写前完成构建和下述离线检查。正式切换仍须保留旧镜像和配置，在维护窗口完成停写、备份及隔离恢复核验。若平台会自动切换，先按现行变更流程落实保护措施。

## 当前源码能复用到哪一步

`deploy/Dockerfile.api` 的运行阶段从 `python:3.11-slim` 开始，依次安装系统库、按 `services/paddle_ocr/requirements.lock` 安装锁定的 CPU 依赖、准备两套模型，再安装 `fonts-wqy-zenhei` 提供中文替代字形。模型在成品中位于 `/app/.local/ocr-runtime`。之后才引入 JRE、构建标识、业务代码和 JAR。只改业务逻辑或版本标识通常可以沿用前面的层。

构建层命中时整步跳过。pip 缓存挂载只帮助重复执行安装时复用已有下载。切换构建器、清理缓存、更新上游基础镜像或改变前置指令都可能导致重建。`--no-cache` 也不能单独证明缓存挂载为空。[Docker 构建缓存](https://docs.docker.com/build/cache/optimize/) · [构建缓存失效](https://docs.docker.com/build/cache/invalidation/)

| 改动 | 本次发布动作 |
| --- | --- |
| 仅审批、财务、UI 或一般业务代码 | 保持 OCR 依赖输入稳定，仍按同一提交制作 API 与 Web，复验版本和受影响业务 |
| 仅中文字体、系统库或 PDF 渲染依赖 | 更新受影响层，复验不嵌字形的中文 PDF。当前字体层在模型之后，单独更新该层可保留前面的模型层 |
| Python、Paddle、锁文件、模型清单或准备脚本 | 重建受影响的依赖及后续层，复验模型完整性、代表性票据识别、人工核对与预览 |
| 新架构、系统基础镜像变更或安全修补 | 重新审核平台、依赖来源和兼容性。当前锁定目标为 `linux/amd64`，其他架构须单独适配和验收 |

## 在交付前离线检查 API 成品

在 Linux 构建机上，使用目标提交的完整源码根目录和已核对来源的本机 API 镜像。先设置 `API_IMAGE` 为实际标签或镜像 ID。示例只运行两个临时检查进程，不拉镜像、不启动校务服务、不挂载校方数据。第二项只读挂载仓库内的合成样例，要求 Docker 引擎能访问该路径。

```bash
set -eu
: "${API_IMAGE:?请先指定本地 API 镜像}"
image_id="$(docker image inspect --format '{{.Id}}' "$API_IMAGE")"
test "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image_id")" = linux/amd64
docker run --rm --pull=never --network none --entrypoint python3 "$image_id" \
  -B -m services.risk.runtime_probe check
docker run --rm --pull=never --network none --entrypoint python3 \
  --mount "type=bind,src=$PWD/services/risk/tests/digital_invoice_fixture.py,dst=/app/preview_check.py,readonly" \
  "$image_id" -B -c 'from preview_check import check_cjk_preview; check_cjk_preview()'
```

两次均应退出 0。第一项输出 `ok`，核对依赖版本、模块和模型文件摘要，不执行推理。第二项走 PDFium 渲染路径检查缺少嵌入字体的中文页。上线前还要在隔离验收校用合成扫描件实测识别、金额、购销双方、原文定位、补正和归档预览。不要覆盖旧档案底图。源码机的 `python -B scripts/prepare-ocr.py --verify` 只检查本机模型目录。

切换后查 `/healthz`、`/api/v1/status`、`/version.json`，用同版 `node scripts/version-check.mjs --api "$SITE" --web "$SITE"` 检查一致性，并**另行比对目标版本和完整提交**。两端都停留在旧版也可能一致。若异常，停止下一校发布，保留证据并按原交付方式回退该校成套镜像及配置。

## 后续把共用基础镜像做成可交付能力

1. **公司维护一个无学校数据的运行基础层。** 在受控构建机封装 Linux 系统库、Python 3.11、锁定的 PaddlePaddle / PaddleOCR 和 PDFium、`PP-OCRv6_small_det` 与 `PP-OCRv6_small_rec` 模型及中文字体。不得含客户配置、凭据、业务数据库、票据、授权或签发私钥。
2. **按内容发布。** 记录上游基础镜像摘要、架构、软件版本、锁文件与模型清单摘要、准备脚本版本、字体版本和检查结果。通过审核后发布到受控镜像库，由业务构建按不可变摘要引用。镜像仓库摘要、本机镜像 ID、源码提交和每校发行包签名分别记录。[Docker 固定基础镜像](https://docs.docker.com/build/building/best-practices/)
3. **分开验证首次构建和日常更新。** 先从零构建基础层并验证来源，再换干净构建机，预置或拉取同一摘要。仅限制 OCR 依赖下载，保留其他构建所需来源，分别模拟改审批和改 UI。检查没有重复下载 Paddle、模型和字体，记录耗时与下载量。仍要在最终 API 中以运行账号执行上面的两项检查。
4. **先两所隔离测试校，再逐批交付。** 对两校分别签发和验收，核对互不混用校码、配置、授权、密钥和业务数据。演练恢复上一套已签发成品，验证历史票据和账务。保留前版成品与对应基础层，不能依赖构建缓存完成回退。

完成构建流程改造、冷构建与跨机构建验证、按校签发和回退演练后，再把这一节改为正式操作步骤。现阶段直接使用上面的缓存与离线发行方案。
