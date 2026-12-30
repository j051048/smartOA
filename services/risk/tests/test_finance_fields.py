"""Local fixtures only. Boundary cases adapted from nexus-ai-kuaiji
tests/test_intelligence_checks.py and nexus-ai-command tests/unit/test_finance_tools.py.
"""

import pytest

from services.risk.finance_fields import extract


def page(text, n=1):
    return {"page": n, "method": "text", "lines": [
        {"text": s, "box": [.05, i / 20, .9, (i + 1) / 20]} for i, s in enumerate(text.splitlines())]}


def codes(result):
    return {item["code"] for item in result["issues"]}


INVOICE = """电子发票（普通发票）
发票号码：26123456789012345678
开票日期：2026年12月10日
购买方：实验学校 销售方：文具有限公司
项目名称 数量 单价 金额 税率 税额
*办公用品*打印纸 2 50.00 100.00 13% 13.00
合 计 ￥100.00 ￥13.00
价税合计（大写）壹佰壹拾叁元整 （小写）￥113.00"""
RECEIPT = """物资签收单
单据编号：QS-20261210-01
品名 数量 单价 金额
打印纸 2 56.50 113.00
合计金额：113.00元"""


def test_invoice_preserves_evidence_and_compares_net_with_items():
    doc = extract([page(INVOICE)], "voucher")
    assert doc["kind"] == "invoice"
    assert doc["number"] == "26123456789012345678"
    assert doc["totalCents"] == 11300
    assert doc["netCents"] == 10000 and doc["taxCents"] == 1300
    assert (doc["buyer"], doc["seller"], doc["date"]) == ("实验学校", "文具有限公司", "2026-12-10")
    assert not doc["issues"]
    fields = {e["field"]: e["value"] for e in doc["evidence"]}
    assert fields == {"开票日期": "2026年12月10日", "发票号码": doc["number"], "购买方": "实验学校",
                      "销售方": "文具有限公司", "未税金额": "100.00", "税额": "13.00", "价税合计": "113.00"}
    for e in doc["evidence"]:
        assert e["value"] in e["text"] and e["text"] in INVOICE
        assert e["page"] == e["confidence"] == 1
        assert e["text"] == INVOICE.splitlines()[e["line"] - 1]
        assert e["box"] == [.05, (e["line"] - 1) / 20, .9, e["line"] / 20]
    assert doc["lines"] == [{"name": "打印纸", "quantity": "2", "unitPriceCents": 5000,
                              "amountCents": 10000, "page": 1, "confidence": 1,
                              "line": 6, "box": [.05, .25, .9, .3],
                              "unitPrice": "50.00", "taxCents": 1300, "taxRate": "13",
                              "evidence": "*办公用品*打印纸 2 50.00 100.00 13% 13.00"}]


def test_kind_comes_from_paper_not_upload_option():
    doc = extract([page(RECEIPT)], "invoice")
    assert doc["kind"] == "receipt"
    assert doc["number"] == "QS-20261210-01"
    assert doc["totalCents"] == 11300 and doc["lines"][0]["unitPriceCents"] == 5650
    assert codes(doc) == {"kind_mismatch"}
    assert not extract([page(RECEIPT)], "custom")["issues"]
    doc = extract([page("报销说明\n合计金额 1000")], "invoice")
    assert doc["kind"] == "unknown" and doc["totalCents"] is None
    assert codes(doc) == {"unknown_kind"}


def test_separate_invoice_code_and_never_coerce_tax_missing_to_zero():
    doc = extract([page("发票代码: 006543210123\n- 发票号码: 000123\n- 金额: 100")], "invoice")
    assert doc["number"] == "000123" and doc["invoiceCode"] == "006543210123"
    assert doc["totalCents"] is None
    assert {"missing_total", "missing_tax", "missing_rows"} <= codes(doc)


def test_full_width_labelled_values_and_exact_cents():
    text = """增值税专用发票
发 票 号 码：００１２３４５６
名称：标签纸数量２.５单价１，０００．００金额２，５００．００
金额（不含税）：2,500.00 税额：0.00
价 税 合 计：￥２，５００．００"""
    doc = extract([page(text)], "invoice")
    assert doc["totalCents"] == 250000 and doc["number"] == "00123456"
    assert not doc["issues"]
    assert doc["lines"][0]["quantity"] == "2.5"
    assert doc["lines"][0]["unitPriceCents"] == 100000
    assert all(e["value"] in e["text"] for e in doc["evidence"])


def test_ocr_native_multiline_cells_take_lowest_score_and_never_join_pages():
    p = page("物资签收单\n单据编号\nQS0001\n品名\n数量\n单价\n金额\n复印纸\n箱\n2\n1000.00\n2000.00", 1)
    p["method"] = "ocr"
    for i, line in enumerate(p["lines"]):
        line["confidence"] = .73 if line["text"] == "1000.00" else .97
        line["box"] = [0, i / 20, .8, (i + 1) / 20]
    result = extract([p, page("总计：2000", 2)], "receipt")
    assert result["number"] == "QS0001"
    assert result["totalCents"] == 200000 and result["lines"][0]["unitPriceCents"] == 100000
    assert result["lines"][0]["confidence"] == .73
    assert result["lines"][0]["line"] == 8
    assert result["lines"][0]["box"] == [0, .35, .8, .6]
    assert result["evidence"][0]["line"] == 2
    assert result["evidence"][0]["box"] == [0, .05, .8, .15]
    assert result["lines"][0]["page"] == 1 and result["evidence"][-1]["page"] == 2
    assert codes(result) == {"low_confidence"}
    assert result["issues"][0]["page"] == 1


def test_do_not_derive_missing_unit_price():
    doc = extract([page("验收单\n复印纸 数量：2 金额：4000\n合计：4000")], "receipt")
    assert doc["lines"][0]["unitPriceCents"] is None
    assert codes(doc) == {"incomplete_row"}


def test_calculate_at_original_price_precision():
    doc = extract([page("签收单\n螺丝 3 0.333333 1.00\n合计：1.00")], "receipt")
    assert doc["lines"][0]["unitPriceCents"] == 33
    assert doc["lines"][0]["unitPrice"] == "0.333333"
    assert doc["lines"][0]["taxRate"] is None and doc["lines"][0]["taxCents"] is None
    assert codes(doc) == {"price_precision"}


def test_cross_check_each_amount_independently():
    text = INVOICE.replace("2 50.00 100.00 13% 13.00", "3 50.00 120.00 13% 15.00")
    doc = extract([page(text.replace("113.00", "112.99"))], "invoice")
    assert codes(doc) == {"line_amount_mismatch", "line_tax_mismatch", "tax_sum_mismatch",
                          "lines_total_mismatch", "lines_tax_mismatch"}
    assert doc["totalCents"] == 11299


@pytest.mark.parametrize("value", ["213.001", "0213.00", "A213.00", ".213.00", "213.00 200.00",
                                   "213.00.5", "213e6", "-213.00", "10000000000.00", "1,23",
                                   "− 213.00", "USD 213.00", "213.00 美元"])
def test_refuse_cropped_ambiguous_or_invalid_amount(value):
    doc = extract([page(f"电子发票\n未税金额：213.00\n税额 0\n价税合计：{value}")], "invoice")
    assert doc["totalCents"] is None
    assert "missing_total" in codes(doc)


def test_conflicting_originals_never_contribute_a_single_total():
    doc = extract([page(INVOICE), page(RECEIPT, 2)], "voucher")
    assert doc["kind"] == "unknown" and doc["lines"] == []
    assert doc["totalCents"] is None and codes(doc) == {"mixed_documents"}
    doc = extract([page(INVOICE), page("发票号码：88888888", 2)], "invoice")
    assert doc["number"] is None and doc["totalCents"] is None
    assert "ambiguous_number" in codes(doc)
    doc = extract([page(RECEIPT + "\n合计金额 100.00")], "receipt")
    assert doc["totalCents"] is None and "ambiguous_amount" in codes(doc)


@pytest.mark.parametrize("second, expected", [
    (INVOICE.replace("26123456789012345678", "26123456789012345679"), "multiple_invoices"),
    (INVOICE.replace("发票号码：26123456789012345678", ""), "multiple_invoices"),
    (INVOICE, "duplicate_invoice_copy"),
])
@pytest.mark.parametrize("one_page", [False, True])
def test_identical_totals_do_not_merge_invoices_or_duplicate_copies(second, expected, one_page):
    pages = [page(INVOICE + "\n" + second)] if one_page else [page(INVOICE), page(second, 2)]
    doc = extract(pages, "voucher")
    assert expected in codes(doc)
    assert doc["lines"] == []
    assert doc["totalCents"] is doc["netCents"] is doc["taxCents"] is None
    assert doc["number"] is doc["buyer"] is doc["seller"] is None
    assert any(e["field"] == "发票号码" and e["page"] == 1 for e in doc["evidence"])


def test_same_legacy_number_with_different_codes_in_one_attachment():
    legacy = INVOICE.replace("26123456789012345678", "12345678\n发票代码：0123456789")
    doc = extract([page(legacy), page(legacy.replace("0123456789", "0123456788"), 2)], "invoice")
    assert {"multiple_invoices", "ambiguous_number"} <= codes(doc)
    assert doc["number"] is doc["invoiceCode"] is doc["totalCents"] is None


def test_repeated_page_heading_with_a_single_total_is_one_invoice():
    part, footer = INVOICE.split("合 计")
    second = "电子发票（普通发票）\n发票号码：2612 3456 7890 1234 5678\n合 计" + footer.replace(" （小写）", "\n（小写）")
    doc = extract([page(part), page(second, 2)], "invoice")
    assert doc["totalCents"] == 11300 and len(doc["lines"]) == 1
    assert not doc["issues"]


def test_number_on_a_line_below_title_stays_anchored_and_is_checked_for_duplicates():
    text = INVOICE.replace("\n发票号码：", " 发票号码：\n")
    doc = extract([page(text)], "voucher")
    assert doc["number"] == "26123456789012345678"
    assert doc["evidence"][0]["text"] == "\n".join(text.splitlines()[:2])
    assert "multiple_invoices" in codes(extract([page(text), page(text.replace("78", "79"), 2)], "invoice"))


@pytest.mark.parametrize("stamp", ["（红字）", "负数", " 红字增值税专用发票"])
def test_abnormal_invoice_marker_is_reported_even_with_positive_numbers(stamp):
    text = INVOICE.replace("（普通发票）", "（普通发票）" + stamp)
    assert "abnormal_invoice" in codes(extract([page(text)], "invoice"))


@pytest.mark.parametrize("amount", ["￥-250.00", "-￥250.00", "负 250.00"])
def test_credit_amount_keeps_its_own_evidence(amount):
    doc = extract([page("电子发票（红字）\n发票号码：26123456789012345678\n价税合计（小写）" + amount)], "invoice")
    assert "credit_invoice" in codes(doc)
    assert any(e["field"] == "红字金额" and e["value"] == "250.00" for e in doc["evidence"])
    assert not doc["totalCents"]


@pytest.mark.parametrize("unit", ["项", "台班", "人次", "平方米", "卷", "课时", "小时"])
def test_service_units_remain_separate_when_ocr_joins_quantity_and_unit_price(unit):
    source = INVOICE.replace("*办公用品*打印纸 2 50.00", f"*教学服务*课程服务 {unit} 250.00")
    doc = extract([page(source)], "invoice")
    item, = doc["lines"]
    assert (item["name"], item["quantity"], item["unitPrice"]) == ("课程服务", "2", "50.00")
    assert item["evidence"] in source and codes(doc) == {"ocr_joined_columns"}


@pytest.mark.parametrize("row", ["2.550.00 125.00", "2.5 50.00125.00"])
def test_joined_decimal_quantity_or_net_column_must_match_vat_and_amount(row):
    text = f"""电子发票（普通发票）
发票号码：26123456789012345678
项目名称 单位 数量 单价 金额 税率 税额
*食品*原料 公斤 {row}1.5%1.88
合计 ￥125.00 ￥1.88
价税合计 ￥126.88"""
    doc = extract([page(text)], "invoice")
    item, = doc["lines"]
    assert (item["name"], item["quantity"], item["unitPrice"]) == ("原料", "2.5", "50.00")
    assert (item["amountCents"], item["taxRate"], item["taxCents"]) == (12500, "1.5", 188)
    assert codes(doc) == {"ocr_joined_columns"}
    assert not extract([page(text.replace("1.88", "1.77"))], "invoice")["lines"]


def test_ocr_joined_amount_and_rate_need_header_and_both_arithmetic_checks():
    # PP-OCRv6 on the synthetic invoice PNG combines two columns into 2000.000%.
    row = "展示台 2 1000.00 2000.000% 0.00"
    text = ("电子发票（普通发票)\n发票号码：26900000001798452558\n项目名称数量单价 金额 税率税额\n"
            + row + "\n合计￥2000.00¥0.00\n价税合计（小写）￥2000.00")
    doc = extract([page(text)], "invoice")
    assert doc["totalCents"] == 200000
    assert doc["lines"][0]["unitPriceCents"] == 100000
    assert doc["lines"][0]["amountCents"] == 200000
    assert doc["lines"][0]["evidence"] == row
    assert codes(doc) == {"ocr_joined_columns"}
    for bad in (text.replace("1000.00", "500.00"), text.replace("000%", "0013%"),
                text.replace("项目名称数量单价 金额 税率税额", "")):
        assert not extract([page(bad)], "invoice")["lines"]


def test_invoice_number_does_not_include_machine_identifier():
    text = INVOICE.replace("26123456789012345678", "0012 3456\n机器编号：889998888").replace("实验学校", "实 验 学 校")
    doc = extract([page(text)], "invoice")
    assert doc["number"] == "00123456" and not doc["issues"]
    assert doc["evidence"][0]["value"] == "0012 3456"
    assert any(item["value"] == "实 验 学 校" for item in doc["evidence"])


def test_receipt_totals_include_quantity_only_when_independently_verified():
    text = "签收单\n设备名称 数量 单价 金额\n电脑2台¥1500.00¥3000.00\n合计 2 3000"
    doc = extract([page(text)], "receipt")
    assert doc["lines"][0]["name"] == "电脑"
    assert doc["lines"][0]["quantity"] == "2"
    assert doc["totalCents"] == 300000 and not doc["issues"]
    doc = extract([page(text.replace("合计 2", "合计 3"))], "receipt")
    assert doc["totalCents"] is None and "ambiguous_amount" in codes(doc)


def test_date_and_parties_keep_only_unambiguous_applicable_values():
    extra = "\n生产日期：2025-12-1\n开票日期：2026.12.10\n供应商电话：12345678\n购买方税号：91345678"
    doc = extract([page(INVOICE + extra)], "invoice")
    assert (doc["buyer"], doc["seller"], doc["date"]) == ("实验学校", "文具有限公司", "2026-12-10")
    doc = extract([page(INVOICE + "\n开票日期：2026.12.11\n购买方：其他单位\n销方：其他商行")], "invoice")
    assert doc["date"] is doc["buyer"] is doc["seller"] is None
    assert codes(doc) == {"ambiguous_metadata"}
    doc = extract([page(RECEIPT + "\n开票日期：2025.12.1\n验收日期：2026/1/2")], "receipt")
    assert doc["date"] == "2026-01-02" and doc["netCents"] is None and doc["taxCents"] is None
    doc = extract([page(RECEIPT + "\n签收日期：2025.2.29")], "receipt")
    assert doc["date"] is None and codes(doc) == {"invalid_date"}


def test_blank_party_header_does_not_swallow_the_next_label():
    for first in ("购买方", "购买方信息", "购买方名称", "购买方信息：", "购买方服务编号：12345", "购买方： "):
        doc = extract([page(f"电子发票\n{first}\n销售方：供应中心")], "invoice")
        assert doc["buyer"] is None and doc["seller"] == "供应中心"
    doc = extract([page("电子发票\n购方名称：\n实验学校\n销方：\n名称：办公用品中心")], "invoice")
    assert doc["buyer"] == "实验学校" and doc["seller"] == "办公用品中心"


def test_digital_number_and_date_are_strings_and_never_copied_to_code():
    text = INVOICE.replace("26123456789012345678", "0012 3456 7890 1234 5678")
    doc = extract([page(text.replace("2026年12月10日", "2026 年 12 月 10 日"))], "voucher")
    assert (doc["number"], doc["invoiceCode"], doc["date"]) == ("00123456789012345678", None, "2026-12-10")
    assert not doc["issues"]
    doc = extract([page(text + "\n发票代码：00123456789012345678")], "invoice")
    assert doc["invoiceCode"] is None and codes(doc) == {"ambiguous_number"}
    legacy = INVOICE.replace("26123456789012345678", "00000010\n发票代码：0123456789")
    doc = extract([page(legacy)], "invoice")
    assert (doc["number"], doc["invoiceCode"]) == ("00000010", "0123456789")


def test_pair_names_must_be_in_invoice_header_and_never_guessed_from_one_name():
    title, parties = "电子发票（普通发票）", "名 称：实验学校 名 称：示例商贸部"
    doc = extract([page(title + "\n" + parties + "\n购买方信息 销售方信息")], "voucher")
    assert (doc["buyer"], doc["seller"]) == ("实验学校", "示例商贸部")
    assert all(ref["text"] == parties and ref["value"] in parties for ref in doc["evidence"])
    for text in [title + "\n名称：示例商贸部", title + "\n项目名称 数量 单价 金额\n" + parties,
                 "签收单\n" + parties, title + "\n名称： 名称：示例商贸部"]:
        doc = extract([page(text)], "voucher")
        assert doc["buyer"] is doc["seller"] is None


@pytest.mark.parametrize("glued", ["100.0013%13.00", "100.00 13%13.00", "100.00 13 % 13.00"])
def test_joined_vat_and_long_prices_require_exact_checks(glued):
    text = INVOICE.replace("2 50.00 100.00 13% 13.00", f"批2 49.9999999999999999 {glued}")
    doc = extract([page(text)], "invoice")
    item, = doc["lines"]
    assert (item["name"], item["quantity"], item["unitPrice"]) == ("打印纸", "2", "49.9999999999999999")
    assert (item["amountCents"], item["taxCents"], item["unitPriceCents"]) == (10000, 1300, 5000)
    assert codes(doc) == {"ocr_joined_columns"}
    for bad in [text.replace(glued, glued[:-5] + "14.00"), text.replace("批2 ", "批3 ")]:
        assert not extract([page(bad)], "invoice")["lines"]


def test_invoice_unit_price_is_not_truncated_or_rounded_before_multiplication():
    text = INVOICE.replace("2 50.00", "3 33.3333333333333333")
    doc = extract([page(text)], "voucher")
    assert not doc["issues"] and doc["lines"][0]["unitPriceCents"] == 3333
    too_long = text.replace("33.3333333333333333", "33.33333333333333331")
    doc = extract([page(too_long)], "voucher")
    assert doc["lines"][0]["unitPrice"] is None and "incomplete_row" in codes(doc)


def test_join_quantity_price_only_when_one_split_agrees_with_both_totals():
    source = INVOICE.replace("*办公用品*打印纸 2 50.00", "*办公用品**印刷耗材*打印纸 批 250.00")
    doc = extract([page(source)], "invoice")
    item, = doc["lines"]
    assert (item["name"], item["quantity"], item["unitPrice"]) == ("打印纸", "2", "50.00")
    assert codes(doc) == {"ocr_joined_columns"}
    for bad in (source.replace("13.00", "14.00"), source.replace("250.00", "251.00")):
        assert not extract([page(bad)], "invoice")["lines"]
    # Two valid interpretations, 1 × 11 or 11 × 1.
    ambiguous = source.replace("250.00 100.00 13% 13.00", "111 11.00 13% 1.43")
    assert not extract([page(ambiguous)], "invoice")["lines"]


def test_wrapped_item_does_not_take_distant_text_or_adjacent_item():
    p = page(INVOICE.replace("合 计", "不相关的说明\n*用品*笔 2 1.00 2.00 0% 0.00\n合 计"))
    p["lines"][6]["box"] = [.05, .70, .13, .72]
    doc = extract([p], "invoice")
    assert [line["name"] for line in doc["lines"]] == ["打印纸", "笔"]
