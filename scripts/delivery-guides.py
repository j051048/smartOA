"""Build standalone UTF-8 handbooks from reviewed Markdown. Requires markdown-it-py."""
import argparse
from base64 import b64encode
from html import escape
from pathlib import Path
from urllib.parse import unquote

from markdown_it import MarkdownIt

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "output"
DESTINATION = OUTPUT / "商业交付V9"
GUIDES = [
    ("guide-admin.md", "01-学校管理员使用手册", "学校管理", "新校开通与日常维护"),
    ("guide-teacher.md", "02-教师操作教程", "教职工", "报账、补件与日常办公"),
    ("guide-ops.md", "03-公司运维手册", "公司运维", "交付与服务保障"),
    ("school-install.md", "04-标准化安装说明", "部署人员", "学校服务器部署"),
    ("linux-delivery.md", "06-Linux一键交付", "校方运维", "新校安装、证书、升级及恢复演练"),
    ("company-school-package.md", "07-公司后台出包", "公司运营", "生成学校专属离线交付包"),
    ("customer-demo.md", "05-客户演示步骤", "演示人员", "使用隔离演示数据"),
]

CSS = """
:root{font:16px/1.78 "PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:#1d3842;
  --brand:#076b65;--muted:#516a73;--line:#dce6e6;--wash:#f3f8f8;background:var(--wash)}
*{box-sizing:border-box}
body,h1,h2,h3,p,ul,ol,figure{margin:0}
a{color:var(--brand);text-underline-offset:4px}
a:focus-visible,summary:focus-visible{outline:3px solid #e6aa26;outline-offset:3px}
header{background:white;border-bottom:1px solid var(--line)}
.top,main,footer{max-width:1180px;margin:auto;padding:0 32px}
.top,footer,.brand{display:flex;align-items:center;justify-content:space-between;gap:12px}
.top{min-height:72px}
.brand{font-size:18px;letter-spacing:.02em;font-weight:700}
.mark{width:36px;height:36px;border-radius:10px;background:center/contain no-repeat}
small,footer{font-size:14px;color:var(--muted)}
main{display:grid;grid-template-columns:240px minmax(0,1fr);align-items:start;gap:36px;padding-top:36px}
nav{position:sticky;top:20px;max-height:calc(100vh - 40px);overflow:auto}
summary{font-weight:700;cursor:pointer;padding:4px 0 12px}
nav a{display:block;border-left:2px solid #caddda;text-decoration:none;
  padding:7px 0 7px 14px;font-size:15px;color:#385660;line-height:1.6;overflow-wrap:anywhere}
nav a:hover,nav a:focus-visible{border-color:var(--brand);background:#e2efec;color:var(--brand)}
.help{margin-top:24px;border-top:1px solid #cdd;line-height:1.8;padding-top:16px}
.keys{white-space:nowrap}
.mobile-title{display:none}
article{min-width:0;overflow-wrap:anywhere;background:white;border:1px solid var(--line);
  border-radius:12px;padding:clamp(22px,4vw,52px)}
.topic{color:var(--brand);font-size:14px;font-weight:700}
h1,h2,h3,h4{line-height:1.45;text-wrap:balance}
h1{font-size:clamp(28px,3vw,36px);margin:6px 0 18px}
h2{font-size:23px;color:#094e50;padding-top:24px;border-top:1px solid var(--line);margin:36px 0 16px;scroll-margin-top:8px}
h3{font-size:19px;margin:24px 0 10px}
h4{font-size:17px;margin:20px 0 8px}
strong,li::marker{color:#075e5c}
p,ul,ol,table,pre,figure,blockquote{margin-bottom:16px}
li+li{margin-top:8px}
ul,ol{padding-left:1.55em}
table{width:100%;border-collapse:collapse;font-size:15px;line-height:1.68}
th,td{padding:10px 12px;text-align:left;vertical-align:top;border:1px solid #d6e3e1}
th{background:#e6f3f0;color:#074f50}
td:first-child{font-weight:600;color:#224c50}
code{font: .92em/1.7 Consolas,monospace;background:#edf4f3;border-radius:4px;padding:.1em .22em}
pre,blockquote{background:var(--wash);border-left:3px solid #70bbb0;padding:14px 18px;
  white-space:pre-wrap;margin-left:0;margin-right:0}
pre code{padding:0;background:none}
blockquote p:last-child{margin:0}
figure{margin:24px auto;text-align:center}
figure img{display:block;width:auto;height:auto;max-width:100%;max-height:620px;margin:auto;
  border:1px solid var(--line);border-radius:8px}
figcaption{margin-top:8px;font-size:14px;color:var(--muted)}
footer{padding-top:24px;padding-bottom:34px}
@media(max-width:880px){
  .top,main,footer{padding-left:18px;padding-right:18px}
  .top{min-height:60px}
  .brand{font-size:16px;gap:8px}
  main{display:block;padding-top:16px}
  nav{position:static;max-height:none;margin-bottom:16px}
  .help{margin-top:14px;padding-top:10px}
  .mobile-title{display:inline}
  .audience{display:none}
  nav a{padding-top:5px;padding-bottom:5px}
  article{padding:24px 18px}
  h2{font-size:21px}
  th,td{padding:7px;font-size:14px}
}
@media(max-width:480px){
  :root{background:white}
  .top small{font-size:13px}
  article{border:none;padding:14px 0}
  .help small{font-size:13px}
  td:first-child{min-width:4.2em}
}
@page{size:A4;margin:14mm 15mm}
@media print{
  :root{font-size:10.5pt;line-height:1.6;background:white;color:#172d34}
  nav,footer{display:none}
  main,article,.top{display:block;border:none;padding:0;margin:0;max-width:none}
  .top{min-height:0;display:flex;padding-bottom:2mm}
  .mark,.mobile-title{display:none}
  .audience{display:inline}
  .brand{font-size:12pt}
  .topic{margin-top:4mm}
  h1{font-size:20pt}h2{font-size:14pt;margin:5mm 0 2mm;padding-top:3mm}
  h3,h4{font-size:12pt;margin:4mm 0 1mm}
  h1,h2,h3,h4,thead{break-after:avoid}
  p,ul,ol,table,pre,figure,blockquote{margin-bottom:3mm}
  table{font-size:10pt}
  th,td{padding:1.5mm 2mm}
  th{color:#16383e}
  tr,figure,li{break-inside:avoid}
  figure{margin:4mm auto}
  figure img{max-height:136mm}
  figcaption,small{font-size:9pt}
  p,li{orphans:2;widows:2}
  pre{font-size:9.5pt;margin:2mm 0;padding:2mm;overflow-wrap:anywhere}
}
"""


def embedded_png(path):
    data = path.read_bytes()
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError(f"请使用 PNG 截图：{path}")
    return "data:image/png;base64," + b64encode(data).decode("ascii")


def render(source, name, audience, topic):
    path = ROOT / "contracts" / source
    md = MarkdownIt("commonmark", {"html": False}).enable("table")
    tokens = md.parse(path.read_text(encoding="utf-8"))
    headings, sections = [], []
    screenshots = 0
    for i, token in enumerate(tokens):
        if token.type == "heading_open" and token.tag == "h1":
            headings.append(tokens[i + 1].content)
        if token.type == "heading_open" and token.tag == "h2":
            anchor = f"section-{len(sections) + 1}"
            token.attrSet("id", anchor)
            sections.append(f'<a href="#{anchor}">{escape(tokens[i + 1].content)}</a>')
        if token.type != "inline":
            continue
        for child in token.children or ():
            if child.type == "link_open" and not child.attrGet("href").startswith(("#", "https://")):
                raise ValueError(f"{source} 中的本地链接请改用行内代码标出文件名")
            if child.type != "image":
                continue
            image = (path.parent / unquote(child.attrGet("src"))).resolve()
            if not image.is_relative_to(OUTPUT.resolve()) or image.suffix.lower() != ".png":
                raise ValueError(f"只允许引用 output 目录内的演示截图：{image}")
            if len(token.children) != 1 or tokens[i - 1].type != "paragraph_open" or not child.content:
                raise ValueError(f"{source} 中的图片请单独成段并填写说明")
            child.attrSet("src", embedded_png(image))
            tokens[i - 1].tag = tokens[i + 1].tag = "figure"
            screenshots += 1
    if len(headings) != 1 or not sections:
        raise ValueError(f"{source} 需要一个主标题及至少一个二级标题")
    if source in {"guide-admin.md", "guide-teacher.md"} and screenshots < 2:
        raise ValueError(f"{source} 请至少配两张演示截图")

    def with_caption(items, index, options, env):
        image = md.renderer.image(items, index, options, env)
        return image + f"<figcaption>{escape(items[index].content)}</figcaption>"

    md.renderer.rules["image"] = with_caption
    body = md.renderer.render(tokens, md.options, {})
    title = escape(headings[0])
    icon = embedded_png(ROOT / "apps/web/public/icons/icon-192.png")
    document = f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>{title} · 校园智慧办公</title>
<style>{CSS}.mark{{background-image:url("{icon}")}}</style>
</head>
<body id="top">
<header><div class="top"><div class="brand"><span class="mark"></span>校园智慧办公</div>
<small class="audience">{audience} · 离线手册</small><small class="mobile-title">{title}</small></div></header>
<main>
<nav aria-label="本页目录"><details open><summary>本页目录</summary>{''.join(sections)}</details>
<div class="help"><small>电脑按 <span class="keys">Ctrl + P</span>，Mac 按 <span class="keys">⌘ + P</span>，选择打印机或“另存为 PDF”。</small></div></nav>
<article><div class="topic">{topic}</div>{body}</article>
</main>
<footer><span>校园智慧办公 · {audience}</span><a href="#top">回到目录 ↑</a></footer>
</body></html>
"""
    print(f"{name} · {len(sections)} 节 · {screenshots} 张截图")
    return document


def main():
    parser = argparse.ArgumentParser(description="生成各自独立、可打印的离线 HTML 手册")
    parser.add_argument("--school-only", action="store_true", help="仅生成学校管理员和教师两份")
    parser.add_argument("--output-directory", type=Path, default=DESTINATION, help="本批次手册目录")
    args = parser.parse_args()
    guides = GUIDES[:2] if args.school_only else GUIDES
    files = [(args.output_directory / f"{guide[1]}.html", render(*guide)) for guide in guides]
    args.output_directory.mkdir(parents=True, exist_ok=True)
    for path, document in files:
        path.write_bytes(document.encode("utf-8"))


if __name__ == "__main__":
    main()
