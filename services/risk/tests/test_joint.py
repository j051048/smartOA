"""Synthetic cross-document examples, no DB or remote service."""
from copy import deepcopy
import hashlib
import json
import unittest
from unittest.mock import patch

from services.risk import contract_worker, finance_pair, joint_worker
from services.risk.joint_fields import extract
from services.risk.recognize import RecognitionError
from services.risk.tests.test_contract_agent import page
from services.risk.tests.test_contract_policy import config, frame

BUYER = "星河实验学校"
SELLER = "星河设备有限公司"
INVOICE = """电子发票（普通发票）
开票日期：2026-12-18
购买方：星河实验学校 销售方：星河设备有限公司
未税金额：1800.00
价税合计（大写）贰仟元整 （小写）￥2000.00"""
RECEIPT = """物资签收单
签收日期：2026年12月19日
收货单位：星河实验学校
供货单位：星河设备有限公司
合计金额：2000.00元"""
CONTRACT = """教学设备采购合同
甲方（采购方）：星河实验学校
乙方（供应商）：星河设备有限公司
签订日期：2026-12-15
合同总金额：人民币2,000.00元
乙方应提交发票和签收单。
验收后支付尾款300元。"""
APPROVAL = """采购审批单
申请日期：2026-11-30
审批日期：2026-12-12
采购单位：星河实验学校
供应商：星河设备有限公司
预算金额：2500.00元"""
MINUTES = """校务会议纪要
会议时间：2026年12月10日
采购单位：星河实验学校
供应商：星河设备有限公司
议定金额：0.20万元"""
RAW = b"only a test fixture"


class JointFieldTests(unittest.TestCase):
    def test_five_kinds_and_exact_quotes(self):
        for body, kind, day in ((INVOICE, "invoice", 18), (RECEIPT, "receipt", 19), (CONTRACT, "contract", 15),
                                (APPROVAL, "approval", 12), (MINUTES, "minutes", 10)):
            with self.subTest(kind=kind):
                pages = [page(body)]
                facts = extract(pages)
                self.assertEqual((kind, BUYER, SELLER, f"2026-12-{day}", []),
                                 tuple(facts[x] for x in ("kind", "buyer", "seller", "date", "notices")))
                self.assertEqual(250000 if kind == "approval" else 200000, facts["amountCents"])
                self.assertEqual(kind == "approval", facts["limit"])
                self.assertEqual({e["field"] for e in facts["evidence"]}, {"kind", "amountCents", "date", "buyer", "seller"})
                for e in facts["evidence"]:
                    self.assertEqual(pages[0]["lines"][e["line"]-1]["text"], e["text"])

    def test_unknown_and_mixed_document_become_manual(self):
        for pages in ([page("采购金额：3000元\n请提交采购审批单")], [page(CONTRACT), page(MINUTES, 2)],
                      [page(INVOICE + "\n" + RECEIPT)], [page("发票和签收单")]):
            data = extract(pages)
            self.assertEqual(data["kind"], "unknown")
            self.assertEqual(data["evidence"], [])
            self.assertTrue(data["notices"])
            self.assertIsNone(data["amountCents"])

    def test_no_guess_from_supplier_mentions_or_incidental_dates(self):
        result = extract([page("采购申请审批表\n预计审批日期：2026-01-15\n申请日期：2025-12-01\n供应商应于2月交货。\n违约金额：500元")])
        self.assertEqual(result["kind"], "approval")
        for key in ("date", "amountCents", "seller"):
            self.assertIsNone(result[key])
        self.assertEqual("2026-01-01", extract([page("校务会议纪要\n会议时间：2026-01-01 14:30")])["date"])
        result = extract([page(MINUTES + "\n供应商：第二公司\n会议日期：2026-02-29\n议定金额：1100元")])
        self.assertTrue(result["notices"])
        self.assertIsNone(result["seller"])
        self.assertIsNone(result["amountCents"])
        self.assertIsNone(result["date"])

    def test_avoid_partial_number_matches(self):
        for amount in ("0", "-20", "2000.001", "1,23", "200元或300元", "1 000元", "20%", "USD2000", "2000美元",
                       "1.5e3", "10000000000", "2000000万元", "１２０／５"):
            with self.subTest(amount=amount):
                facts = extract([page("采购审批单\n预算金额：" + amount)])
                self.assertIsNone(facts["amountCents"])
                self.assertFalse(facts["limit"])
                self.assertTrue(facts["notices"])

    def test_upper_bound_and_actual_are_different(self):
        result = extract([page("会议纪要\n议定金额：不超过人民币2.5万元")])
        self.assertEqual((True, 2500000), (result["limit"], result["amountCents"]))
        self.assertTrue(extract([page("会议纪要\n采购金额：1500元以内")])["limit"])
        actual = extract([page(APPROVAL + "\n成交金额：1980.58元")])
        self.assertEqual((False, 198058), (actual["limit"], actual["amountCents"]))
        self.assertTrue(actual["notices"])

    def test_roles_not_order_of_sides(self):
        facts = extract([page("购销合同\n甲方（供货方）：星河设备有限公司\n乙方（采购人）：星河实验学校")])
        self.assertEqual((BUYER, SELLER), (facts["buyer"], facts["seller"]))
        result = extract([page("购销合同\n甲方：星河设备有限公司\n乙方：星河实验学校")])
        self.assertEqual((BUYER, SELLER), (result["buyer"], result["seller"]))
        self.assertTrue(result["notices"])
        result = extract([page("购销合同\n甲方：星河设备有限公司\n乙方：星河学校服务公司")])
        self.assertIsNone(result["seller"])
        self.assertIsNone(result["buyer"])
        self.assertTrue(result["notices"])

    def test_multiline_page_numbers_and_confidence(self):
        source = [page("校务会议纪要"), page("项目 A\n会议日期：2026年1月2日", 2, .7)]
        source[1]["lines"][1]["box"] = [-.1, .3, .6, .41]
        result = extract(source)
        self.assertTrue(result["notices"])
        evidence = result["evidence"][1]
        self.assertEqual((2, 2, .7, [0, .3, .6, .41]), tuple(evidence[k] for k in ("page", "line", "confidence", "box")))
        source[1]["lines"][1]["box"] = [.1, .3, .1, .41]
        with self.assertRaisesRegex(RecognitionError, "invalid_evidence"):
            extract(source)


class JointWorkerTests(unittest.TestCase):
    def test_table_sides_numbered_total_and_original_sources(self):
        from services.risk.contract_agent import analyze
        for score in (1, .97):
            pages = [page("试验箱订货合同\n甲方／供方 星河设备有限公司\n乙方/需方：星河实验学校\n签订时间：2026年8月5日",
                          confidence=score),
                     page("1、合同总价为人民币 ¥1680.00 元（大写：人民币壹仟陆佰捌拾元整），已包含服务费。\n"
                          "2、合同签订后支付合同总价款的30%，即人民币504元。", 2, score)]
            original = deepcopy(pages)
            a = analyze(pages)
            fields = joint_worker.report(b"test table", "fixture", pages)["fields"]
            self.assertEqual((a["partyA"], a["partyB"], a["schoolRole"]), (SELLER, BUYER, "B"))
            self.assertEqual((fields["buyer"], fields["seller"]), (BUYER, SELLER))
            self.assertEqual((a["amountCents"], fields["amountCents"]), (168000, 168000))
            self.assertEqual(fields["date"], "2026-08-05")
            evidence = {x["field"]: x for x in fields["evidence"]}
            self.assertEqual(evidence["amountCents"]["page"], 2)
            self.assertEqual(evidence["seller"]["text"], original[0]["lines"][1]["text"])
            scan = {x["field"]: x["value"] for x in contract_worker.scan_fields(pages, a, fields)}
            self.assertEqual(scan, dict(partyA=SELLER, partyB=BUYER, project="试验箱订货"))
            self.assertEqual(pages, original)

    def test_contract_table_does_not_invent_trading_roles_or_resolve_conflicts(self):
        from services.risk.contract_agent import analyze
        pages = [page("设备订货合同\n甲方/需方 星河设备有限公司\n乙方/供方 月光科技有限公司")]
        self.assertEqual(analyze(pages)["schoolRole"], "unknown")
        extra = page("甲方/需方 其他实验学校", 2)
        self.assertIsNone(analyze(pages+[extra])["partyA"])
        self.assertIsNone(extract(pages+[extra])["buyer"])
        for line in ("甲方/需方应支付给星河设备有限公司", "甲方/供方：待定", "甲方/需方\n星河实验学校"):
            sample = [page("订货合同\n" + line)]
            self.assertIsNone(analyze(sample)["partyA"])
            self.assertIsNone(extract(sample)["buyer"])
            self.assertIsNone(extract(sample)["seller"])
        for text in ("1、合同总价为1680元（大写：1600元）", "1、合同总价为1680元或1600元",
                     "1、合同总价为人民币1 680元", "1、合同总价为1680元\n2、合同总价为1800元"):
            self.assertIsNone(extract([page("采购合同\n" + text)])["amountCents"])

    def test_scan_prioritizes_explicit_project_only_when_supported(self):
        def hints(*pages):
            from services.risk.contract_agent import analyze
            rows = contract_worker.scan_fields(pages, analyze(pages), extract(pages))
            return {v["field"]: v for v in rows}
        items = hints(page(CONTRACT), page("项目名称：云端教室升级", 2))
        self.assertEqual(items["project"], dict(value="云端教室升级", field="project", page=2,
                                                 text="项目名称：云端教室升级"))
        self.assertNotIn("project", hints(page(CONTRACT + "\n项目名称：实验室\n项目名称：体育馆")))
        self.assertNotIn("project", hints(page(CONTRACT.replace("教学设备采购合同", "采购合同"))))
        self.assertNotIn("partyA", hints(page(CONTRACT + "\n甲方：另外一所学校")))
        self.assertEqual({}, hints(page(CONTRACT, confidence=.65)))
        self.assertEqual({}, hints(page(INVOICE)))
        self.assertEqual({}, hints(page(CONTRACT + "\n" + INVOICE)))
        roles = hints(page("采购合同\n项目名称：实验室扩建\n采购人：星河实验学校\n供应商：星河设备有限公司"))
        self.assertEqual({k: v["value"] for k, v in roles.items()},
                         dict(project="实验室扩建", buyer=BUYER, seller=SELLER))

    def test_independent_worker_binding_and_verification(self):
        pages = [page(APPROVAL)]
        with patch.object(joint_worker, "read_pages", return_value=("PDFium", pages)) as read:
            result = joint_worker.run(RAW)
            self.assertEqual(result["digest"], hashlib.sha256(RAW).hexdigest())
            self.assertEqual(result["fields"]["kind"], "approval")
            for data, mode in ((RAW, "other"), (b"", "read"), (bytes(5 * 1024 * 1024 + 1), "read")):
                with self.assertRaises(RecognitionError):
                    joint_worker.run(data, mode)
            read.assert_called_once_with(RAW)
        for k, v in (("box", [0, 0, 1, 1]), ("line", 0), ("page", 2), ("text", "unbound"), ("confidence", .1)):
            invalid = deepcopy(result["fields"])
            invalid["evidence"][0][k] = v
            with patch.object(joint_worker, "extract", return_value=invalid):
                with self.assertRaisesRegex(RecognitionError, "invalid_evidence"):
                    joint_worker.report(RAW, "PDFium", pages)

    def test_finance_shared_pages_and_independent_failure(self):
        source = {"engine": "PDFium", "pages": [page(INVOICE)]}
        with patch.object(finance_pair, "recognize_bytes", return_value=source) as read:
            result = finance_pair.pair(RAW, "voucher")
            read.assert_called_once_with(RAW)
            joint = result.pop("joint")
            self.assertEqual(joint, joint_worker.report(RAW, source["engine"], source["pages"]))
            self.assertEqual(result["kind"], joint["fields"]["kind"])
            self.assertEqual(result["totalCents"], joint["fields"]["amountCents"])
            with patch.object(joint_worker, "report", side_effect=RecognitionError("invalid_evidence")):
                self.assertEqual(result, finance_pair.pair(RAW, "voucher"))

    def test_contract_shared_pages_and_independent_failure(self):
        pages = [page(CONTRACT)]
        packet = frame(config(), RAW)
        with patch.object(contract_worker, "read_pages", return_value=("PDFium", pages)) as read:
            result = json.loads(contract_worker.run(packet, "joint_policy"))
            read.assert_called_once_with(RAW)
            scan = result.pop("scan")
            self.assertEqual({v["field"]: v["value"] for v in scan},
                             dict(project="教学设备采购", partyA=BUYER, partyB=SELLER))
            self.assertTrue(all(v["page"] == 1 and v["text"] in CONTRACT for v in scan))
            joint = result.pop("joint")
            self.assertEqual(joint, joint_worker.report(RAW, "PDFium", pages))
            self.assertEqual(result["analysis"]["amountCents"], joint["fields"]["amountCents"])
            self.assertEqual(result, json.loads(contract_worker.run(packet, "policy")))
            with patch.object(joint_worker, "report", side_effect=RecognitionError("invalid_evidence")):
                self.assertEqual(result, json.loads(contract_worker.run(packet, "joint_policy")))
