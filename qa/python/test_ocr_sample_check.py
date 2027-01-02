"""Local accuracy reports contain field identifiers only, including on failures."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import ocr_sample_check as check


class SampleCheckTests(unittest.TestCase):
    def test_counts_missing_fields_and_incorrect_values_separately(self):
        result = check.score("invoice", {"buyer": "example", "line.1.quantity": "1", "joint.amountCents": 930},
                             {"buyer": None, "line.1.quantity": "2", "joint.amountCents": 930})
        self.assertEqual(result["matched"], 1)
        self.assertEqual(result["total"], 3)
        self.assertEqual(result["missing"], ["buyer"])
        self.assertEqual(result["wrong"], ["line.1.quantity"])
        self.assertNotIn("example", json.dumps(result))

    def test_invalid_labels_cannot_give_false_credit(self):
        for expected in ({}, {"number": None}, {"totalCents": True}, {"line.0.name": "fixture"},
                         {"line.1.unitPriceCents": 5.5}, {"unrecognized": "x"}):
            with self.subTest(expected=expected), self.assertRaises(ValueError):
                check.validate("receipt", expected)

    def test_local_only_unique_inputs_and_unreadable_failure_in_denominator(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            label = {"kind": "receipt", "file": "private.pdf", "expected": {"number": "TEST-001"}}
            manifest = root / "samples.json"
            manifest.write_text(json.dumps([label]), encoding="utf-8")
            (root / label["file"]).write_bytes(b"invalid fixture")
            with patch.object(check, "recognize", side_effect=ValueError("private")):
                result = check.evaluate(manifest)
                self.assertEqual((result[0]["matched"], result[0]["total"]), (0, 1))
                self.assertNotIn("private", json.dumps(result))
                manifest.write_text(json.dumps([label, label]), encoding="utf-8")
                with self.assertRaises(ValueError):
                    check.evaluate(manifest)
                for name in ("../outside.pdf", "//host/share/example.pdf", "C:/other.pdf"):
                    manifest.write_text(json.dumps([{**label, "file": name}]), encoding="utf-8")
                    with self.assertRaises(ValueError):
                        check.evaluate(manifest)

    def test_receipt_uses_actual_worker(self):
        from services.risk.tests.test_contract_agent import page
        source = page("物资签收单\n单据编号：QS-20261210-01\n品名 数量 单价 金额\n打印纸 2 56.50 113.00\n合计金额：113.00元")
        with patch("services.risk.finance_pair.recognize_bytes", return_value={"engine": "test", "pages": [source]}):
            observed = check.recognize(b"receipt-test-fixture", "receipt")
        expected = {"kind": "receipt", "lineCount": 1, "line.1.quantity": "2", "line.1.unitPriceCents": 5650,
                    "line.1.amountCents": 11300, "joint.amountCents": 11300}
        self.assertEqual(check.score("receipt", expected, observed)["matched"], len(expected))
