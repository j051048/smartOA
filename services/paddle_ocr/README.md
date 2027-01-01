# 可选的内部文字识别服务

本目录为按白名单导入的 Nexus 组件，来源、校验值、许可边界见 [复用清单](../../vendor/nexus/README.md)。两个 PP-OCRv6 small 模型的文件清单与校验方法见[校园模型准备](校园模型准备.md)。

学校 API 在本机调用[识别子进程](../risk/OCR.md)，直接复用此目录的推理引擎、依赖锁和模型清单，无需另开下述 HTTP 接口。Coolify 构建与多校离线交付请看[镜像交付手册](../../contracts/linux-ocr-image.md)。

## 已准备的接口

- `GET /healthz` 用于检查模型是否就绪。
- `POST /v1/recognize` 使用 Bearer 鉴权。仅接收 1 至 6 页内联 PNG/JPEG，按页传入 `page` 和 `image_data_url`，返回文本块 ID、置信度及输入图像上的像素多边形。PDF 必须先分页转图。长合同应分批提交，并持久化批内页码到合同页码的映射。
- 模型固定为 PP-OCRv6 small 检测和识别。未启用页面自动旋转及几何校正。上线前需用倾斜、反光、盖章和手写样本评估实际效果。文字块不代表完整表格，也不包含合同条款风险结论。

## 运行边界

`requirements.lock` 针对 Linux x86-64、Python 3.11。镜像构建上下文是本目录，容器默认监听 8080。内部网络部署时单独注入至少 32 个非空白 ASCII 字符的随机 `PADDLEOCR_API_TOKEN`，不向小程序或 Web 浏览器公开该值。启动会加载模型，若无本地缓存则可能尝试下载。未经资源及网络授权不要启动真实模型。

轻量验证只运行 [test_service.py](tests/test_service.py) 的模拟引擎，可使用 [风险服务的测试依赖](../risk/requirements-dev.txt)。`smoke.py` 是需要真实模型的另一个入口，默认测试不运行它。
