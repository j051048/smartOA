"""Synthetic digital invoice headings and two-column parties in joint review."""
import unittest

from services.risk.joint_worker import report
from services.risk.tests.test_contract_agent import page


NUMBER = "26900000001234567891"
HEADER = f"电子发 印模（普通发票） 发票号码：{NUMBER}"
NAMES = "名称：样本技术公司 名称：测试商贸部"
BODY = """开票日期：2026年03月06日
{names}
购买方信息 销售方信息 下载次数：
项目名称 规格型号 单位 数量 单价 金额 税率/征收率 税额
合 计 ¥100.00 ¥6.00
价税合计（大写） 壹佰零陆圆整 (小写)¥106.00"""


def original(header=HEADER, names=NAMES, score=.96):
    return page(header + "\n" + BODY.format(names=names), confidence=score)


def fields(source):
    return report(b"synthetic digital invoice", "test", [source])["fields"]


class DigitalJointFieldsTests(unittest.TestCase):
    def check_invoice(self, source):
        found = fields(source)
        self.assertEqual((found["kind"], found["date"], found["amountCents"]), ("invoice", "2026-03-06", 10600))
        self.assertEqual((found["buyer"], found["seller"]), ("样本技术公司", "测试商贸部"))
        evidence = {e["field"]: e for e in found["evidence"]}
        for key in ("buyer", "seller"):
            self.assertEqual(evidence[key]["line"], 3)
            self.assertEqual(evidence[key]["text"], source["lines"][2]["text"])

    def test_stamp_across_title_and_joined_names(self):
        self.check_invoice(original())

    def test_joint_verification_never_uses_a_shared_total_from_multiple_forms(self):
        for number in (NUMBER, "26900000001234567892"):
            with self.subTest(number=number):
                second = original(HEADER.replace(NUMBER, number))
                second["page"] = 2
                result = report(b"two forms", "test", [original(), second])["fields"]
                self.assertEqual(result["kind"], "invoice")
                self.assertTrue(result["notices"])
                self.assertIsNone(result["amountCents"])
                self.assertIsNone(result["seller"])
                self.assertEqual([i["field"] for i in result["evidence"]], ["kind"])

    def test_native_layout_keeps_original_line_for_both_roles(self):
        source = original(f"电子发票（普通发票） 发票号码：{NUMBER}", f"购 {NAMES.replace(' 名称', ' 销 名称')}", 1)
        row = source["lines"][2]
        row["cells"] = [
            {"text": text, "confidence": 1, "box": [x, .12, x + .01, .14]}
            for x, text in zip((.02, .08, .49, .57), row["text"].split())
        ]
        self.check_invoice(source)

    def test_incomplete_heading_references_and_mixed_documents_are_not_invoices(self):
        for heading in (HEADER[:-1], "请提供" + HEADER, HEADER + "作废", HEADER + "\n验收单"):
            with self.subTest(heading=heading):
                self.assertEqual(fields(original(heading))["kind"], "unknown")
        self.assertEqual(fields(original(score=1))["kind"], "unknown")

    def test_missing_and_conflicting_roles_remain_unresolved(self):
        result = fields(original(names="名称：测试商贸部"))
        self.assertIsNone(result["buyer"])
        self.assertIsNone(result["seller"])
        result = fields(original(names=NAMES + "\n购买方：其他公司"))
        self.assertIsNone(result["buyer"])
        self.assertEqual(result["seller"], "测试商贸部")
        self.assertTrue(result["notices"])
