"""Synthetic PDF for the local invoice reader and end-to-end approval tests."""

import re
import sys


def native_pdf(cells, width=600, height=850, font=16):
    """Use a predefined PDF CJK font without embedding a system font or image."""
    content = "".join(
        f"BT /F1 {font} Tf {x} {y} Td <{s.encode('utf-16-be').hex()}> Tj ET\n" for x, y, s in cells
    )
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} {height}] "
        "/Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>",
        "<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light "
        "/Encoding /UniGB-UCS2-H /DescendantFonts [5 0 R] >>",
        "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light "
        "/CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>",
        f"<< /Length {len(content)} >>\nstream\n{content}endstream",
    ]
    data = "%PDF-1.4\n"
    xref = "0000000000 65535 f \n"
    for number, obj in enumerate(objects, 1):
        xref += f"{len(data):010d} 00000 n \n"
        data += f"{number} 0 obj\n{obj}\nendobj\n"
    return (data + f"xref\n0 7\n{xref}trailer\n<< /Size 7 /Root 1 0 R >>\n"
            f"startxref\n{len(data)}\n%%EOF\n").encode("ascii")


def invoice_cells(number="26900000001234567891"):
    if not re.fullmatch("[0-9]{20}", number):
        raise ValueError("A synthetic 20-digit number is required")
    return [
        (31, 441, "教学样例（测试用）"), (335, 441, "电子发票（普通发票）"),
        (632, 441, "发票号码：" + number), (632, 421, "开票日期：2026年12月29日"),
        (45, 367, "名称：示范实验学校"), (497, 367, "名称：示例商贸部"),
        (45, 337, "统一社会信用代码：TEST-BUYER"), (497, 337, "统一社会信用代码：TEST-SELLER"),
        (48, 288, "项目名称"), (213, 288, "规格型号"), (306, 288, "单位"), (366, 288, "数量"),
        (483, 288, "单价"), (645, 288, "金额"), (735, 288, "税率/征收率"), (851, 288, "税额"),
        (22, 261, "*生活服务*教学设备"), (312, 261, "批"), (372, 261, "1"),
        (420, 261, "2475.24752475248"), (622, 261, "2475.25"), (751, 261, "1%"), (835, 261, "24.75"),
        (22, 245, "运输及安装"),
        (43, 124, "合 计"), (615, 124, "￥2475.25"), (828, 124, "￥24.75"),
        (31, 97, "价税合计（大写）贰仟伍佰圆整"), (618, 97, "（小写）￥2500.00"),
        (31, 34, "合成测试样例 · 无效凭据"),
    ]


def digital_invoice(number="26900000001234567891"):
    return native_pdf(invoice_cells(number), width=915, height=480, font=10)


def check_cjk_preview():
    """Fail the image build if PDFium can extract Chinese text but renders a blank page."""
    from io import BytesIO
    from PIL import Image
    from services.risk.contract_pages import render_page

    # No Latin text, numbers or decoration that could hide a missing font.
    sample = native_pdf([(20, 50, "采购发票签收金额")], width=290, height=110, font=30)
    with Image.open(BytesIO(render_page(sample, 1))) as page:
        with page.convert("L") as gray:
            if sum(gray.histogram()[:110]) < 1000:
                raise RuntimeError("PDFium CJK preview missing. Install a Chinese fallback font.")


if __name__ == "__main__":
    sys.stdout.buffer.write(digital_invoice(*sys.argv[1:]))
