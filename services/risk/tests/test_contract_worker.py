"""Exercise exact source checking and the separate long-contract OCR path."""
from copy import deepcopy
import hashlib
from importlib.util import find_spec
from io import BytesIO
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch

from services.risk.contract_agent import analyze
from services.risk.contract_worker import RecognitionError, run, verify
from services.risk.tests.test_contract_agent import A, RISKY, page
from services.risk.tests.test_recognize import _native_pdf


class ContractWorkerTests(unittest.TestCase):
    def test_evidence_must_match_one_original_line(self):
        pages = [page(A), page(RISKY, 2)]
        report = analyze(pages)
        verify(report, pages)
        for key, changed in [("box", [0, 0, 1, 1]), ("line", 0), ("page", 1), ("text", "替换"), ("confidence", .1)]:
            with self.subTest(key=key):
                invalid = deepcopy(report)
                invalid["findings"][0]["evidence"][0][key] = changed
                with self.assertRaisesRegex(RecognitionError, "invalid_evidence"):
                    verify(invalid, pages)
        report["findings"][0]["evidence"].clear()
        with self.assertRaisesRegex(RecognitionError, "invalid_evidence"):
            verify(report, pages)

    @unittest.skipUnless(find_spec("pypdfium2"), "requires the isolated OCR environment")
    def test_long_contract_and_page_bounds(self):
        import pypdfium2 as pdf
        with pdf.PdfDocument.new() as document, pdf.PdfDocument(_native_pdf()) as template:
            for _ in range(30):
                document.import_pages(template)
            out = BytesIO()
            document.save(out)
            data = out.getvalue()
            self.assertEqual(json.loads(run(data, "analyze"))["pages"], 30)
            self.assertTrue(run(data, "30").startswith(b"\xff\xd8"))
            pair = run(data, "archive:29:2")
            cut = 4 + int.from_bytes(pair[:4], "big")
            self.assertEqual(pair[4:cut], run(data, "29"))
            self.assertEqual(pair[cut + 4:], run(data, "30"))
            with self.assertRaises(RecognitionError):
                run(data, "archive:30:2")
            with self.assertRaisesRegex(RecognitionError, "document_invalid"):
                run(data, "31")
            document.import_pages(template)
            out = BytesIO()
            document.save(out)
            with self.assertRaisesRegex(RecognitionError, "document_page_limit"):
                run(out.getvalue(), "analyze")

    @unittest.skipUnless(os.getenv("CAMPUS_TEST_OCR") == "1", "enable real offline inference with -Smoke")
    def test_scanned_contract(self):
        from PIL import Image, ImageDraw, ImageFont
        font = ImageFont.truetype(str(Path(os.environ["WINDIR"]) / "Fonts/msyh.ttc"), 44)
        lines = (A + RISKY).splitlines()
        images = []
        for group in (lines[:6], lines[6:]):
            image = Image.new("RGB", (2150, 640), "white")
            draw = ImageDraw.Draw(image)
            for i, text in enumerate(group):
                draw.text((50, 30 + 95 * i), text, font=font, fill="black")
            images.append(image)
        output = BytesIO()
        images[0].save(output, "PDF", save_all=True, append_images=images[1:], resolution=200, quality=95)
        data = output.getvalue()
        with patch("socket.socket.connect", side_effect=OSError) as connect:
            result = json.loads(run(data, "analyze"))
            connect.assert_not_called()
        self.assertIn("PaddleOCR", result["engine"])
        self.assertEqual(result["pages"], 2)
        self.assertEqual(result["digest"], hashlib.sha256(data).hexdigest())
        self.assertEqual(result["analysis"]["schoolRole"], "A")
        self.assertEqual(result["analysis"]["amountCents"], 12000000)
        for risk in result["analysis"]["findings"]:
            with self.subTest(check=risk["code"]):
                self.assertIn(risk["level"], ("high", "medium"))
                self.assertIn(2 if risk["code"] in ("acceptance", "warranty", "jurisdiction") else 1,
                              [e["page"] for e in risk["evidence"]])
