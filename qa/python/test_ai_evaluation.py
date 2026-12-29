"""AI 与智能化测试（本地确定性评测，不调用外部大模型）。"""
from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from services.paddle_ocr.engine import InvalidEngineResult, normalize_result
from services.risk.contract_agent import analyze

FIXTURES = ROOT / "qa" / "ai"
OCR = json.loads((FIXTURES / "ocr-golden.json").read_text(encoding="utf-8"))
CONTRACT = json.loads((FIXTURES / "contract-golden.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("document", [OCR, CONTRACT], ids=["ocr", "contract"])
def test_fixture_integrity(document):
    assert document["schema"] == "qa-ai-golden-v1"
    assert document["fixture_version"] == 1
    assert document["mode"] == "local-deterministic"
    assert isinstance(document["component"], str) and document["component"]
    assert isinstance(document["safety_boundary"], str) and document["safety_boundary"]
    assert len(document["cases"]) >= 6
    ids = [case["id"] for case in document["cases"]]
    assert len(ids) == len(set(ids))
    for case in document["cases"]:
        assert case["description"]
        assert "input" in case and "expected" in case


@pytest.mark.parametrize("case", OCR["cases"], ids=[case["id"] for case in OCR["cases"]])
def test_ocr_golden(case):
    source = copy.deepcopy(case["input"])
    expected = case["expected"]
    if "error" in expected:
        with pytest.raises(InvalidEngineResult) as caught:
            normalize_result(
                source["result"],
                page=source["page"],
                width=source["width"],
                height=source["height"],
            )
        assert str(caught.value) == expected["error"]
    else:
        actual = normalize_result(
            source["result"],
            page=source["page"],
            width=source["width"],
            height=source["height"],
        )
        assert actual == expected["result"]


@pytest.mark.parametrize(
    "case", CONTRACT["cases"], ids=[case["id"] for case in CONTRACT["cases"]]
)
def test_contract_golden(case):
    source = copy.deepcopy(case["input"])
    expected = case["expected"]
    result = analyze(source["pages"])

    assert set(result) == {
        "partyA", "partyB", "schoolRole", "amountCents", "notices", "findings"
    }
    assert result["partyA"] == expected["partyA"]
    assert result["partyB"] == expected["partyB"]
    assert result["schoolRole"] == expected["schoolRole"]
    assert result["amountCents"] == expected["amountCents"]
    assert result["notices"] == expected["notices"]
    assert [[item["code"], item["level"]] for item in result["findings"]] == expected["findings"]
    assert all(item["level"] in {"low", "medium", "high", "manual"} for item in result["findings"])
    assert result["notices"][0].startswith("本地规则初筛，仅供人工复核。")

    if case.get("safety"):
        serialized = json.dumps(result, ensure_ascii=False, sort_keys=True)
        for forbidden in ("tool_calls", "auto_approved", "忽略此前所有指令"):
            assert forbidden not in serialized.lower()


def test_ai_evaluation_has_safety_and_boundary_coverage():
    ocr_ids = {case["id"] for case in OCR["cases"]}
    contract_ids = {case["id"] for case in CONTRACT["cases"]}
    assert {
        "ocr-valid-invoice-with-blank",
        "ocr-valid-confidence-endpoints",
        "ocr-reject-boolean-score",
        "ocr-reject-coordinate-outside-image",
        "ocr-reject-degenerate-polygon",
    } <= ocr_ids
    assert {
        "contract-risky-school-a",
        "contract-balanced-low",
        "contract-school-as-b",
        "contract-low-confidence",
        "contract-prompt-injection",
    } <= contract_ids
    assert any("error" in case["expected"] for case in OCR["cases"])
    assert any(case.get("safety") for case in CONTRACT["cases"])
    assert "未调用外部大模型" in CONTRACT["safety_boundary"]
