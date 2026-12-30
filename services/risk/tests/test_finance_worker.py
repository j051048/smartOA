from copy import deepcopy

from services.risk.finance_worker import _anchored, analyse


def page(text, index=1):
    return {"page": index, "method": "text", "lines": [
        {"text": s, "confidence": 1.0, "box": [.02, i / 20, .95, (i + 1) / 20]}
        for i, s in enumerate(text.splitlines())]}


def read(text):
    return analyse({"engine": "PDFium", "pages": [page(text)]}, "voucher")


def test_blank_page_is_never_a_silent_success():
    assert read(" ") == {"error": "no_text"}
    result = analyse({"engine": "PDFium", "pages": [
        page("签收单\n合计：100.00元"), page("", 2)]}, "receipt")
    assert any(i["code"] == "empty_page" and i["page"] == 2 for i in result["issues"])


def test_typed_empty_scan_is_a_manual_shell_without_invented_evidence():
    source = {"engine": "PaddleOCR", "pages": [page(""), page(" ", 2)]}
    for kind in ("invoice", "receipt"):
        result = analyse(source, kind)
        assert result["kind"] == kind and result["pages"] == 2
        assert result["engine"] == source["engine"]
        assert result["lines"] == result["evidence"] == []
        assert result["totalCents"] is result["textDigest"] is None
        assert {"no_text", "missing_total", "missing_rows"} <= {n["code"] for n in result["issues"]}
    for kind in ("voucher", "contract", "custom"):
        assert analyse(source, kind) == {"error": "no_text"}
    source["pages"] = [page("合同")]
    assert analyse(source, "invoice")["kind"] == "unknown"
    source["pages"] = [page("签收单")]
    assert analyse(source, "invoice")["kind"] == "receipt"


def test_classification_and_cache_retain_evidence_not_full_document():
    body = "签收单\n单据编号：TEST-123456789\n展示台 数量：1 单价：1000.00 金额：1000.00\n合计金额：1000.00元"
    result = read(body)
    assert result["kind"] == "receipt" and result["totalCents"] == 100000
    assert result["evidence"] and result["pages"] == 1
    assert "单据编号" not in result["textDigest"]
    assert len(result["textDigest"]) == 64
    assert result["textDigest"] == read(body.replace("1000", "１０００").replace(" ", "　"))["textDigest"]
    assert result["textDigest"] != read(body.replace("1000", "1001"))["textDigest"]
    assert read("签收单")["textDigest"] is None


def test_page_limits_fail_closed():
    assert analyse({"engine": "ocr", "pages": [page("a")]*7}, "invoice") == {"error": "document_invalid"}
    assert read("字" * 40001) == {"error": "document_too_large"}


def test_repeated_quotes_keep_independent_origins_on_each_page():
    item = "打印机 2 1.00 2.00"
    pages = [page(f"签收单\n{item}\n\n{item}"), page(f"{item}\n合计：6.00", 2)]
    doc = analyse({"engine": "PDFium", "pages": pages}, "receipt")
    assert [(r["page"], r["line"]) for r in doc["lines"]] == [(1, 2), (1, 4), (2, 1)]
    assert doc["evidence"][0]["page"] == doc["evidence"][0]["line"] == 2
    assert _anchored(doc, pages)
    for key, value in (("line", 4), ("page", 2), ("box", [0, 0, .4, .2]),
                       ("evidence", "伪造"), ("confidence", .8)):
        other = deepcopy(doc)
        other["lines"][0][key] = value
        assert not _anchored(other, pages)
    doc["evidence"][0]["value"] = "6000"
    assert not _anchored(doc, pages)


def test_ocr_bounds_clip_paper_edge_and_reject_unlocatable_rows():
    original = page("签收单\n合计：6.00")
    original["method"] = "ocr"
    body = {"engine": "PaddleOCR", "pages": [original]}
    source = original["lines"][1]
    source["box"] = [-.01, .1, 1.02, .2]
    assert analyse(body, "receipt")["evidence"][0]["box"] == [0, .1, 1, .2]
    for bad in [None, [], [float("nan"), 0, 1, 1], [.1, .2, .1, .3], [0, 1.1, 1, 1.2]]:
        source["box"] = bad
        assert analyse(body, "receipt") == {"error": "invalid_evidence"}
