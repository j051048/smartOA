import pytest
from fastapi.testclient import TestClient

from services.risk.app import MAX_BODY_BYTES, create_app


@pytest.fixture
def client(monkeypatch):
    monkeypatch.delenv("RISK_RECEIPT_LIMIT_CENTS", raising=False)
    with TestClient(create_app()) as local:
        yield local


def review(client, **body):
    response = client.post("/v1/review", json=body)
    assert response.status_code == 200
    result = response.json()
    assert result["requires_manual_review"] is True
    return result


def test_health_and_openapi(client):
    assert client.get("/health").json() == {
        "status": "ok", "mode": "manual_review", "model_configured": False,
    }
    route = client.get("/openapi.json").json()["paths"]["/v1/review"]["post"]
    schema = route["requestBody"]["content"]["application/json"]["schema"]
    assert schema["discriminator"]["propertyName"] == "kind"


@pytest.mark.parametrize("kind", ["contract", "receipt"])
def test_missing_evidence_is_never_normal(client, kind):
    result = review(client, kind=kind)
    assert result["status"] == "manual_review"
    assert result["findings"][0]["code"] in {"missing_quotes", "missing_rows"}


def test_inclusive_limit_and_missing_fields(client):
    rows = [{"id": str(i), "unit_price_cents": n} for i, n in enumerate([99999, 100000, 100001, None])]
    result = review(client, kind="receipt", rows=rows)
    assert result["status"] == "warning"
    assert result["threshold_cents"] == 100000
    assert result["findings"] == [
        {"row_id": "1", "code": "unit_price_at_or_above_limit"},
        {"row_id": "2", "code": "unit_price_at_or_above_limit"},
        {"row_id": "3", "code": "missing_unit_price"},
    ]
    assert review(client, kind="receipt", rows=rows[:1])["status"] == "manual_review"


def test_published_price_preview_is_isolated(client):
    for amount, status in [(98764, "manual_review"), (98765, "warning"), (98766, "warning")]:
        result = client.post("/v1/receipt-preview", json={"unit_price_cents": amount, "threshold_cents": 98765})
        assert result.json()["status"] == status
        assert result.json()["threshold_cents"] == 98765
    for bad in [0, True, "900", 100_000_000_000, 123.5]:
        assert client.post("/v1/receipt-preview", json={"unit_price_cents": 1, "threshold_cents": bad}).status_code == 422
    assert review(client, kind="receipt", rows=[{"id": "a", "unit_price_cents": 98765}])["status"] == "manual_review"


def test_preview_line_amount_inclusive_and_no_ambiguous_inputs(client):
    for value in (99_999, 100_000, 100_001):
        data = {"threshold_cents": 100_000, "line_amount_cents": value}
        out = client.post("/v1/receipt-preview", json=data).json()
        assert out["status"] == ("warning" if value >= 100_000 else "manual_review")
        if value >= 100_000:
            assert out["findings"][0]["code"] == "line_amount_at_or_above_limit"
        assert client.post("/v1/receipt-preview", json={**data, "unit_price_cents": 1}).status_code == 422


def test_threshold_configuration(monkeypatch):
    monkeypatch.setenv("RISK_RECEIPT_LIMIT_CENTS", "50000")
    with TestClient(create_app()) as local:
        result = review(local, kind="receipt", rows=[{"id": "r", "unit_price_cents": 50000}])
        assert result["status"] == "warning"
    monkeypatch.setenv("RISK_RECEIPT_LIMIT_CENTS", "0")
    with pytest.raises(ValueError):
        create_app()


def test_exact_quotes_are_local_to_a_single_page(client):
    pages = [{"page": 7, "text": "甲方验收后付款。验收期十日。"}]
    quotes = [
        {"page": 7, "quote": "甲方验收后付款"},
        {"page": 7, "quote": "验收"},
        {"page": 7, "quote": "预付"},
        {"page": 8, "quote": "验收期十日"},
    ]
    result = review(client, kind="contract", pages=pages, quotes=quotes)
    assert result["matched_quotes"] == 1
    assert result["status"] == "manual_review"
    assert result["findings"] == [
        {"code": "ambiguous_quote", "page": 7, "quote_index": 1},
        {"code": "quote_not_found", "page": 7, "quote_index": 2},
        {"code": "missing_page", "page": 8, "quote_index": 3},
    ]
    assert "甲方" not in str(result)
    assert review(client, kind="contract", pages=pages, quotes=quotes[:1])["status"] == "manual_review"


@pytest.mark.parametrize("amount", [False, -1, "100000", 10.5, 10**12])
def test_invalid_money(client, amount):
    payload = {"kind": "receipt", "rows": [{"id": "r1", "unit_price_cents": amount}]}
    assert client.post("/v1/review", json=payload).status_code == 422


@pytest.mark.parametrize("payload", [
    {"kind": "other"},
    {"kind": "receipt", "pages": []},
    {"kind": "receipt", "rows": [{"id": "x"}] * 2},
    {"kind": "contract", "pages": [{"page": 1, "text": "sensitive"}] * 2},
    {"kind": "contract", "url": "https://example.invalid/sensitive"},
    {"kind": "contract", "quotes": [{"page": 1, "quote": "  "}]},
])
def test_bad_requests_do_not_reflect_input(client, payload):
    response = client.post("/v1/review", json=payload)
    assert response.status_code == 422
    assert response.json() == {"detail": "invalid_review_request"}


def test_transport_limits(client):
    assert client.post("/v1/review", content=b"not json").status_code == 415
    payload = {"kind": "contract", "text": "A" * MAX_BODY_BYTES}
    assert client.post("/v1/review", json=payload).status_code == 413
