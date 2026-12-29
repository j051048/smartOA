"""Synthetic, in-memory fixtures. Run the real model with setup-ocr.ps1 -Smoke."""

from importlib.util import find_spec
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

from PIL import Image, ImageDraw, ImageFont

from services.risk import recognize as reader


def _encode(image, fmt, **options):
    out = BytesIO()
    image.save(out, fmt, **options)
    return out.getvalue()


def _native_pdf():
    # Place the amount first in content-stream order, to exercise row sorting.
    texts = [(350, 500, "￥2575.00"), (45, 500, "价税合计（小写）"), (20, 610, "电子发票")]
    content = "".join(
        f"BT /F1 16 Tf {x} {y} Td <{s.encode('utf-16-be').hex()}> Tj ET\n" for x, y, s in texts
    )
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 850] "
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


class ReadDocuments(unittest.TestCase):
    def test_rows_keep_columns_and_confidence(self):
        rows = reader._lines([
            reader._Piece("100.00", 0.8, 110, 42, 150, 61),
            reader._Piece("签收单", 1.0, 20, 10, 60, 30),
            reader._Piece("打印纸", 0.95, 10, 40, 55, 60),
        ], 200, 100)
        self.assertEqual([l["text"] for l in rows], ["签收单", "打印纸 100.00"])
        self.assertEqual(rows[1]["confidence"], 0.85)
        self.assertEqual(rows[1]["box"], [0.05, 0.4, 0.75, 0.61])

    def test_reject_invalid_bytes_without_echoing_contents(self):
        proc = subprocess.run(
            [sys.executable, "-B", "-m", "services.risk.recognize"],
            input=b"synthetic private content", capture_output=True, timeout=20,
        )
        self.assertNotEqual(proc.returncode, 0)
        self.assertNotIn(b"synthetic private content", proc.stderr)
        self.assertNotIn(b"Traceback", proc.stderr)
        self.assertEqual(json.loads(proc.stdout), {"code": "document_invalid"})

    def test_reject_oversized_and_animated_inputs_before_inference(self):
        image = Image.new("1", (5000, 4001))
        animated = _encode(Image.new("RGB", (8, 8)), "PNG", save_all=True,
                           append_images=[Image.new("RGB", (8, 8), "white")])
        with self.assertRaisesRegex(reader.RecognitionError, "document_too_large"):
            reader.recognize_bytes(_encode(image, "PNG"))
        with self.assertRaisesRegex(reader.RecognitionError, "document_invalid"):
            reader.recognize_bytes(animated)
        with self.assertRaisesRegex(reader.RecognitionError, "document_too_large"):
            reader.recognize_bytes(bytes(reader.MAX_DOCUMENT_BYTES + 1))

    @unittest.skipUnless(find_spec("pypdfium2"), "requires the isolated OCR environment")
    def test_native_text_uses_no_ocr(self):
        with patch.object(reader, "_ocr") as ocr:
            doc = reader.recognize_bytes(_native_pdf())
            ocr.assert_not_called()
        self.assertEqual(doc["engine"], "PDFium")
        lines = doc["pages"][0]["lines"]
        self.assertEqual([l["text"] for l in lines], ["电子发票", "价税合计（小写） ￥2575.00"])
        self.assertTrue(all(l["confidence"] == 1 for l in lines))
        with patch.object(reader, "MAX_PAGE_CHARACTERS", 5):
            with self.assertRaisesRegex(reader.RecognitionError, "document_too_large"):
                reader.recognize_bytes(_native_pdf())

    @unittest.skipUnless(find_spec("pypdfium2"), "requires the isolated OCR environment")
    def test_pdf_limits_and_corrupt_bytes(self):
        import pypdfium2 as pdf

        for size, count, code in [(100, 7, "document_page_limit"), (2000, 1, "document_too_large")]:
            with pdf.PdfDocument.new() as document:
                for _ in range(count):
                    document.new_page(size, size).close()
                out = BytesIO()
                document.save(out)
            with self.assertRaisesRegex(reader.RecognitionError, code):
                reader.recognize_bytes(out.getvalue())
        with self.assertRaisesRegex(reader.RecognitionError, "document_invalid"):
            reader.recognize_bytes(b"%PDF-invalid")

    @unittest.skipUnless(os.getenv("CAMPUS_TEST_OCR") == "1", "enable real inference with -Smoke")
    def test_offline_chinese_receipt(self):
        import pypdfium2 as pdf

        font = ImageFont.truetype(str(Path(os.environ["WINDIR"]) / "Fonts/msyh.ttc"), 48)
        image = Image.new("RGB", (1440, 370), "white")
        draw = ImageDraw.Draw(image)
        rows = [["校园办公用品签收单"], ["物品名称", "数量", "单价", "金额"],
                ["激光打印机", "2", "1200.00", "2400.00"]]
        for i, columns in enumerate(rows):
            for x, text in zip([65, 550, 810, 1150], columns):
                draw.text((x, 32 + i * 98), text, font=font, fill="black")
        with pdf.PdfDocument(_native_pdf()) as document, pdf.PdfDocument(
            _encode(image, "PDF", resolution=150)
        ) as scan:
            document.import_pages(scan)
            mixed = BytesIO()
            document.save(mixed)
        with patch("socket.socket.connect", side_effect=OSError) as connect:
            for data in (_encode(image, "PNG"), _encode(image, "JPEG"), mixed.getvalue()):
                pages = reader.recognize_bytes(data)["pages"]
                if data.startswith(b"%PDF-"):
                    self.assertEqual([(p["page"], p["method"]) for p in pages],
                                     [(1, "text"), (2, "ocr")])
                lines = pages[-1]["lines"]
                self.assertEqual([l["text"] for l in lines], [" ".join(cols) for cols in rows])
                self.assertTrue(all(0 <= v <= 1 for l in lines for v in l["box"]))
            invoice = Image.new("RGB", image.size, "white")
            draw = ImageDraw.Draw(invoice)
            for index, text in enumerate(("电子发票（普通发票）", "发票号码：26123456789012345678",
                                          "价税合计（小写）113.00")):
                draw.text((55, 32 + index * 100), text, font=font, fill="black")
            page = reader.recognize_bytes(_encode(invoice, "PNG"))["pages"][0]
            transcript = "\n".join(line["text"] for line in page["lines"])
            for expected in ("电子发票", "26123456789012345678", "113.00"):
                self.assertIn(expected, transcript)
            connect.assert_not_called()
