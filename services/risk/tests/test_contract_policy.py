"""Policy snapshots, supplemental terms and the Java to Python wire format."""

import hashlib
import json
import subprocess
import sys
import unittest
from importlib.util import find_spec
from unittest.mock import patch

from services.risk.contract_agent import CHECKS, Policy, analyze
from services.risk.contract_worker import MAX_DOCUMENT, MAX_POLICY, RecognitionError, run, verify
from services.risk.tests.test_contract_agent import A, RISKY, page
from services.risk.tests.test_recognize import _native_pdf


def config(**overrides):
    checks = [dict(code=code, enabled=True, level="medium", keywords=[]) for code in CHECKS]
    return dict({"paymentDays": 7, "warrantyMonths": 12, "checks": checks}, **overrides)


def frame(policy, data):
    encoded = json.dumps(policy, ensure_ascii=False).encode("utf-8")
    return len(encoded).to_bytes(4, "big") + encoded + data


def evaluate(pages, options):
    result = analyze(pages, Policy.parse(options))
    verify(result, pages)
    return {f["code"]: f for f in result["findings"]}


class ContractPolicyTests(unittest.TestCase):
    def test_thresholds_are_request_scoped(self):
        pages = [page(A + "验收合格后15日内付款。质保期一年。")]
        initial = analyze(pages)
        self.assertEqual(initial, analyze(pages, Policy.parse(config())))
        flags = evaluate(pages, config(paymentDays=15, warrantyMonths=13))
        self.assertEqual(flags["payment"]["level"], "medium")
        self.assertIn("15天", flags["payment"]["reason"])
        self.assertEqual(flags["warranty"]["level"], "medium")
        self.assertIn("13个月", flags["warranty"]["reason"])
        adjacent = evaluate(pages, config(paymentDays=14, warrantyMonths=12))
        self.assertTrue(all(adjacent[c]["level"] == "low" for c in ("payment", "warranty")))
        self.assertEqual(initial, analyze(pages))

    def test_disabled_ignores_builtin_and_keywords_without_dropping_check(self):
        options = config()
        options["checks"][1].update(enabled=False, keywords=["不承担"])
        options["checks"].reverse()
        flags = evaluate([page(A + RISKY)], options)
        self.assertEqual(list(flags), list(CHECKS))
        self.assertEqual(flags["exemption"]["level"], "manual")
        self.assertIn("停用", flags["exemption"]["reason"])
        self.assertEqual(flags["exemption"]["evidence"], [])
        self.assertEqual(flags["imbalance"]["level"], "high")

    def test_literal_terms_cross_wrapped_text_with_exact_source_rows(self):
        options = config()
        options["checks"][0].update(level="high", keywords=["切换方案", "A.*B"])
        pages = [page(A + "允许切换"), page("方 案。\nA　.*Ｂ\nＡ.*Ｂ\nA123B", 2)]
        item = evaluate(pages, options)["imbalance"]
        self.assertEqual(item["level"], "high")
        self.assertIn("切换方案", item["reason"])
        self.assertIn("A.*B", item["reason"])
        self.assertEqual([(e["page"], e["line"]) for e in item["evidence"]],
                         [(1, 3), (2, 1), (2, 2), (2, 3)])
        gap = evaluate([page("允许切换"), page("", 2), page("方案。\nA123B", 3)], options)
        self.assertEqual(gap["imbalance"]["level"], "manual")

    def test_keyword_supplements_without_lowering_high_risk(self):
        options = config()
        options["checks"][1].update(keywords=["额外指标"])
        item = evaluate([page(A + "乙方不承担任何责任。\n额外指标。")], options)["exemption"]
        self.assertEqual(item["level"], "high")
        self.assertIn("额外指标", item["reason"])
        self.assertEqual([e["line"] for e in item["evidence"]], [3, 4])

    def test_bad_config_fails_before_reading_original(self):
        cases = [config(paymentDays=v) for v in (0, 91, True, 5.3, "7")]
        cases.extend(config(warrantyMonths=v) for v in (0, 121, False))
        cases.extend([config(checks=[]), config(extra=1), None])
        for changes in [dict(code="exemption"), dict(enabled=0), dict(level="low"), dict(anything=True),
                        dict(keywords="xy"), dict(keywords=["ＡＢ", "AB"]), dict(keywords=["aa", "a a"]),
                        dict(keywords=["字"]), dict(keywords=["a\nb"]), dict(keywords=["x" * 33]),
                        dict(keywords=[str(i+10) for i in range(21)])]:
            value = config()
            value["checks"][0].update(changes)
            cases.append(value)
        frames = [frame(policy, b"X" * 20) for policy in cases]
        frames.extend([b"", b"\x00\x00\x00\x01\xff", (MAX_POLICY + 1).to_bytes(4, "big")])
        with patch("services.risk.contract_worker.read_pages") as read:
            for data in frames:
                with self.assertRaisesRegex(RecognitionError, "invalid_policy"):
                    run(data, "policy")
            with self.assertRaisesRegex(RecognitionError, "document_too_large"):
                run(frame(config(), bytes(MAX_DOCUMENT + 1)), "policy")
            read.assert_not_called()

    @unittest.skipUnless(find_spec("pypdfium2"), "requires the isolated OCR environment")
    def test_cli_policy_header_leaves_original_digest_unchanged(self):
        options = config()
        options["checks"][2].update(keywords=["价税合计"])
        raw = _native_pdf()
        proc = subprocess.run([sys.executable, "-B", "-m", "services.risk.contract_worker", "policy"],
                              input=frame(options, raw), capture_output=True, timeout=20, check=True)
        report = json.loads(proc.stdout)
        self.assertEqual(report["digest"], hashlib.sha256(raw).hexdigest())
        item = report["analysis"]["findings"][2]
        self.assertEqual(item["level"], "medium")
        self.assertIn("价税合计", item["evidence"][0]["text"])
