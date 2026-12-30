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
from services.risk.finance_worker import analyse
from services.risk.joint_worker import report
from services.risk.tests.digital_invoice_fixture import digital_invoice, invoice_cells, native_pdf


def _encode(image, fmt, **options):
    out = BytesIO()
    image.save(out, fmt, **options)
    return out.getvalue()


def _native_pdf():
    # Place the amount first in content-stream order, to exercise row sorting.
    texts = [(350, 500, "￥2575.00"), (45, 500, "价税合计（小写）"), (20, 610, "电子发票")]
    return native_pdf(texts)


class ReadDocuments(unittest.TestCase):
    def assert_digital_invoice(self, data, method):
        source = reader.recognize_bytes(data)
        self.assertEqual(source["pages"][0]["method"], method)
        result = analyse(source, "voucher")
        self.assertEqual(result["issues"], [])
        self.assertEqual(result["kind"], "invoice")
        joint = report(data, source["engine"], source["pages"])["fields"]
        self.assertEqual((joint["kind"], joint["amountCents"], joint["date"]), ("invoice", 250000, "2026-12-29"))
        self.assertEqual(result["number"], "26900000001234567891")
        self.assertIsNone(result["invoiceCode"])
        self.assertEqual(result["date"], "2026-12-29")
        self.assertEqual((result["buyer"], result["seller"]), ("示范实验学校", "示例商贸部"))
        evidence = {e["field"]: e for e in result["evidence"]}
        self.assertLess(evidence["购买方"]["box"][2], evidence["销售方"]["box"][0])
        self.assertGreater(evidence["发票号码"]["box"][0], .5)
        self.assertEqual((result["netCents"], result["taxCents"], result["totalCents"]), (247525, 2475, 250000))
        item, = result["lines"]
        self.assertEqual((item["name"], item["quantity"], item["unitPrice"]),
                         ("教学设备运输及安装", "1", "2475.24752475248"))
        self.assertEqual((item["unitPriceCents"], item["amountCents"], item["taxCents"]), (247525, 247525, 2475))
        self.assertIn("\n运输及安装", item["evidence"])
        self.assertEqual(item["box"][3], source["pages"][0]["lines"][item["line"]]["box"][3])

    @unittest.skipUnless(find_spec("pypdfium2"), "requires the isolated OCR environment")
    def test_visible_text_ignores_off_page_footer_and_folds_wrapped_tax_category(self):
        cells = invoice_cells()
        rows = [(x, y, "*生活服务**安装服" if value == "*生活服务*教学设备" else
                 "务*设备安装" if value == "运输及安装" else value) for x, y, value in cells]
        rows.extend([(32, -450, "隐藏页脚"), (960, 97, "价税合计￥9999.99")])
        with patch.object(reader, "_ocr", side_effect=AssertionError("visible native text must be used")):
            source = reader.recognize_bytes(native_pdf(rows, width=915, height=480, font=10))
        self.assertEqual(source["pages"][0]["method"], "text")
        self.assertNotIn("隐藏页脚", str(source))
        self.assertNotIn("9999.99", str(source))
        result = analyse(source, "voucher")
        self.assertEqual(result["issues"], [])
        self.assertEqual(result["totalCents"], 250000)
        line, = result["lines"]
        self.assertEqual((line["name"], line["quantity"], line["unitPrice"]),
                         ("设备安装", "1", "2475.24752475248"))
        self.assertIn("务*设备安装", line["evidence"])
        self.assertGreater(line["box"][3], 0.48)

    @unittest.skipUnless(find_spec("pypdfium2"), "needs PDFium")
    def test_native_digital_invoice(self):
        with patch.object(reader, "_ocr") as ocr:
            self.assert_digital_invoice(digital_invoice(), "text")
            ocr.assert_not_called()

    @unittest.skipUnless(find_spec("pypdfium2"), "needs PDFium")
    def test_two_native_forms_in_one_pdf_must_be_split_before_filling(self):
        import pypdfium2 as pdf

        for number, reason in (("26900000001234567891", "duplicate_invoice_copy"),
                               ("26900000001234567892", "multiple_invoices")):
            with self.subTest(reason=reason), pdf.PdfDocument(digital_invoice()) as first, \
                    pdf.PdfDocument(digital_invoice(number)) as second:
                first.import_pages(second)
                out = BytesIO()
                first.save(out)
                data = out.getvalue()
                source = reader.recognize_bytes(data)
                result = analyse(source, "voucher")
                self.assertIn(reason, {issue["code"] for issue in result["issues"]})
                self.assertIsNone(result["totalCents"])
                self.assertEqual(result["lines"], [])
                self.assertEqual([e["page"] for e in result["evidence"] if e["field"] == "发票号码"], [1, 2])
                joint = report(data, source["engine"], source["pages"])["fields"]
                self.assertIsNone(joint["amountCents"])
                self.assertTrue(joint["notices"])

    @unittest.skipUnless(os.getenv("CAMPUS_TEST_OCR") == "1", "enable real inference with -Smoke")
    def test_offline_digital_invoice(self):
        for scale, size, fmt in [(3, 37, "PNG"), (2, 26, "JPEG")]:
            font = ImageFont.truetype(str(Path(os.environ["WINDIR"]) / "Fonts/msyh.ttc"), size)
            image = Image.new("RGB", (915 * scale, 480 * scale), "white")
            draw = ImageDraw.Draw(image)
            cells = invoice_cells()
            if fmt == "JPEG":
                for x, label in [(14, "购买方信息"), (454, "销售方信息")]:
                    cells.extend((x, 370 - 12 * i, c) for i, c in enumerate(label))
                for y in [180, 351, 679, 735, 845]:
                    draw.line((13, y, 1812, y), fill="red")
                for x in [13, 65, 900, 970, 1812]:
                    draw.line((x, 180, x, 351), fill="red")
            for x, y, s in cells:
                draw.text((x * scale, (480 - y) * scale), s, font=font, fill="black")
            with self.subTest(format=fmt), patch("socket.socket.connect", side_effect=OSError) as connect:
                self.assert_digital_invoice(_encode(image, fmt, quality=84), "ocr")
                connect.assert_not_called()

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
