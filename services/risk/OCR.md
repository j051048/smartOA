# 校园报账本地 OCR

[四场景联调](../../contracts/company-coolify.md)中的合成 PDF 可通过文本层验证金额、日期和证据位置。该步骤不能证明拍照图片识别率或外部模型效果。学校 API 的票据异常解释需要经办财务另行触发。

## 学校容器

Linux x86-64 使用 [Dockerfile.api](../../deploy/Dockerfile.api) 内的 Python 3.11、[锁定依赖](../paddle_ocr/requirements.lock)、[两套模型](../paddle_ocr/校园模型准备.md)和中文字体。构建时分别检查中文 PDF 预览与运行环境，验收还需用图片走一次实际识别。若构建在下载 PaddlePaddle 时超时，按[镜像交付手册](../../contracts/linux-ocr-image.md)排查依赖下载和缓存，保留哈希校验。更新审批、财务、UI 时优先复用已验证的构建层，多校部署可直接交付预构建的离线发行包。

## Windows 开发机

Windows x64 在仓库根目录执行下列命令。需要 uv 和 Python 3.12，中文自检使用系统的微软雅黑字体。首次安装会从 PyPI 下载二进制依赖，并按需从官方源准备已固定的模型。已有离线缓存时可加 `-Offline`。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/setup-ocr.ps1 -Smoke
```

[安装脚本](../../scripts/setup-ocr.ps1) 使用独立的 `.local/ocr-venv` 和 [Windows 版本锁](requirements-ocr-win.lock)。[模型准备脚本](../../scripts/prepare-ocr.py) 校验两个 PP-OCRv6 small 模型的六个文件。安装脚本只将校验通过的模型复制到 `.local/ocr-runtime/official_models`，让 PaddleX 在单独的目录写缓存。识别前 [Nexus PaddleEngine](../paddle_ocr/engine.py) 再次按固定清单校验副本。模型缺失或校验失败时停止推理。

## 本机样本复验

在仓库之外的受控目录里放置已获准使用的原件及 UTF-8 编码的 `samples.json`。先由经办人对照原件录入期望值，再运行脚本。支持 JPG、PNG、PDF，单份不超过 5 MiB。Word 合同请先在本机核对后导出 PDF。下面用合成资料说明格式。

```json
[
  {"kind":"invoice","file":"invoice.pdf","expected":{"kind":"invoice","number":"26900000001234567891","totalCents":10600,"joint.amountCents":10600}},
  {"kind":"receipt","file":"receipt.jpg","expected":{"kind":"receipt","number":"QS-001","lineCount":1,"line.1.quantity":"2","line.1.unitPriceCents":5650,"totalCents":11300}},
  {"kind":"contract","file":"contract.pdf","expected":{"kind":"contract","partyA":"星河实验学校","partyB":"样本公司","amountCents":168000,"joint.seller":"样本公司"}}
]
```

在项目根目录执行 `.local/ocr-venv/Scripts/python.exe -B scripts/ocr_sample_check.py "样本目录/samples.json"`。脚本复用本地票据、合同和联合审核，不调用学校或供应商接口。明细从第 1 行计，金额用整数分，数量和编号保留字符串，日期用 YYYY-MM-DD。前缀 `joint.` 表示核验联合审核模块提取的字段。

输出按清单顺序列出各样本匹配数、总数、漏识别和错识别的字段名。未识别的整份材料计入分母。同一文件不允许重复计数，多个分辨率或转换件应作为同一原件的不同输入条件分开报告。退出码 0 表示标注字段均匹配，不代表未标注字段、票据真伪或合同风险结论正确。不要将清单、原件或识别全文加入仓库。

## 处理方式

学校 API 通过 [finance_pair.py](finance_pair.py) 调用[票据提取逻辑](finance_worker.py)。默认开启 `CAMPUS_OCR_REUSE_MODEL=true`，满足条件的发票、签收单和通用凭证可复用本机识别进程。关闭后按单份材料启动进程。该开关只影响运行时的模型加载，不能解决构建时的依赖下载超时。请用仓库根目录作为工作目录，Windows 原生加载器使用相对路径读取模型。识别时关闭 PaddleX 远端模型探测。原件通过标准输入传入内存，识别模块不上传原件或写入原件文件。标准输出中的证据可能包含个人或业务信息，调用方应避免记录。

需要独立验证识别环节时，可用 `.local/ocr-venv/Scripts/python.exe -B -m services.risk.recognize`。标准输入是附件原始字节，标准输出是 UTF-8 JSON。成功时返回 `engine` 和 `pages`，每页包含从 1 开始的 `page`、`method` 与 `lines`。每行包含 `text`、`confidence` 和相对页面左上角的归一化矩形 `box`，坐标依次为左、上、右、下。失败时返回 `code` 并以非零状态退出。

- 原生 PDF 优先按文字坐标重排表格行。文字页的置信度 1 表示直接读取了文本层，不能证明内容真实或金额正确。
- 扫描页、带旋转标记的页面、含无法解码字符的页面或图像覆盖过半的页面，按 200 DPI 渲染后在本机 CPU 上识别。PDF 中不同页可以使用不同方式。
- JPEG、PNG 使用 EXIF 方向校正，透明背景按白底处理。OCR 行按文字框位置拼接，以各框字符数加权计算行置信度。倾斜拍摄、手写、合并单元格、印章遮挡、内容与文本层不一致都可能导致误读或漏行，报账时仍需人工对照原件。

## 边界与自检

独立识别模块沿用 [Nexus 票据准备逻辑](../../vendor/nexus/reference/nexus_backend/app/intelligence/documents.py.txt) 的 20 MiB 字节上限，报账入口另有 5 MiB 限制。只接受单帧 JPEG、PNG 和 1 至 6 页 PDF。图片、单页 PDF 的嵌入图像像素总数和扫描页渲染结果各限 2000 万像素，单页最多 3 万字符和 1200 行。超限会拒绝整份材料。空白页保留页码和空行列表。

| 错误码 | 含义 |
| --- | --- |
| `document_invalid` | 文件格式不支持、损坏或无法读取 |
| `document_too_large` | 字节、尺寸、像素或文字超限 |
| `document_page_limit` | PDF 页数超限 |
| `document_unavailable` | 本机识别依赖或模型不可用 |
| `recognition_failed` | 推理失败或返回的识别证据无效 |

合同沿用图像读取、单页像素和字符限制，另由[合同读取模块](contract_pages.py)支持 1 至 30 页 PDF、单份最多 30 万字符。每份最多 5 MiB，自动分析限时 300 秒。每条证据对应原文整行，单项最多展示 120 行，超出会提示。预览从原件按页渲染，标注使用归一化坐标，不改动源文件。手写、印章、低清照片、多栏排版以及图文混排可能影响提取和定位，请核对原件。

`-Smoke` 运行[票据测试](tests/test_recognize.py)、[合同检查](tests/test_contract_agent.py)、[证据校验与扫描件测试](tests/test_contract_worker.py)和[合同规则测试](tests/test_contract_policy.py)，覆盖纯文字 PDF、PNG、JPEG、文字和扫描混合 PDF、跨列合并、两页扫描合同及超限处理。测试会阻止并检查 Python 套接字的连接请求。要在已准备好的机器离线复测，可运行以下命令。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/setup-ocr.ps1 -Offline -Smoke
```
