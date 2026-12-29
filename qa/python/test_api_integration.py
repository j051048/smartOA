"""API接口测试：真实 FastAPI 应用 + 内存传输 + 测试替身引擎（不访问外网/数据库）。"""
from __future__ import annotations

import base64
import io
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from services.paddle_ocr import app as ocr_app
from services.paddle_ocr.engine import ENGINE_VERSION, MODEL, normalize_result
from services.risk.app import create_app as create_risk_app

TOKEN = "qa-integration-test-token-000000000000000000"
AUTH = {"Authorization": f"Bearer {TOKEN}"}


def image_url() -> str:
    output = io.BytesIO()
    Image.new("RGB", (320, 100), "white").save(output, format="PNG")
    return "data:image/png;base64," + base64.b64encode(output.getvalue()).decode()


def ocr_payload(**overrides):
    return {"pages": [{"page": 1, "image_data_url": image_url(), **overrides}]}


class FakeEngine:
    engine_version = ENGINE_VERSION
    model = MODEL

    def recognize(self, image, page):
        return normalize_result(
            {
                "rec_texts": ["税额 69.88"],
                "rec_scores": [0.98],
                "rec_polys": [[[2, 3], [90, 3], [90, 20], [2, 20]]],
            },
            page=page,
            width=image.width,
            height=image.height,
        )


class FlakyEngine(FakeEngine):
    def __init__(self):
        self.fail = True

    def recognize(self, image, page):
        if self.fail:
            raise RuntimeError("provider leaked confidential-contract-text")
        return super().recognize(image, page)


@pytest.fixture
def risk_client(monkeypatch):
    monkeypatch.delenv("RISK_RECEIPT_LIMIT_CENTS", raising=False)
    with TestClient(create_risk_app()) as client:
        yield client


def test_risk_review_http_contract_and_privacy_boundary(risk_client):
    health = risk_client.get("/health")
    assert health.status_code == 200
    assert health.json() == {
        "status": "ok",
        "mode": "manual_review",
        "model_configured": False,
    }

    under = risk_client.post(
        "/v1/review",
        json={"kind": "receipt", "rows": [{"id": "r1", "unit_price_cents": 99999}]},
    )
    assert under.status_code == 200
    assert under.json() == {
        "kind": "receipt",
        "status": "manual_review",
        "requires_manual_review": True,
        "findings": [],
        "threshold_cents": 100000,
    }

    at_limit = risk_client.post(
        "/v1/review",
        json={"kind": "receipt", "rows": [{"id": "r1", "unit_price_cents": 100000}]},
    )
    assert at_limit.status_code == 200
    body = at_limit.json()
    assert body["status"] == "warning"
    assert body["findings"] == [{
        "code": "unit_price_at_or_above_limit",
        "row_id": "r1",
    }]

    contract = risk_client.post(
        "/v1/review",
        json={
            "kind": "contract",
            "pages": [{"page": 1, "text": "验收合格后付款。验收合格后付款。"}],
            "quotes": [
                {"page": 1, "quote": "验收"},
                {"page": 2, "quote": "付款"},
                {"page": 1, "quote": "不存在的条款"},
            ],
        },
    )
    assert contract.status_code == 200
    result = contract.json()
    assert result["kind"] == "contract"
    assert result["status"] == "manual_review"
    assert result["matched_quotes"] == 0
    assert result["findings"] == [
        {"code": "ambiguous_quote", "page": 1, "quote_index": 0},
        {"code": "missing_page", "page": 2, "quote_index": 1},
        {"code": "quote_not_found", "page": 1, "quote_index": 2},
    ]

    invalid = risk_client.post(
        "/v1/review",
        json={
            "kind": "receipt",
            "note": "confidential-contract-text",
            "rows": [{"id": "r1", "unit_price_cents": True}],
        },
    )
    assert invalid.status_code == 422
    assert invalid.json() == {"detail": "invalid_review_request"}
    assert "confidential-contract-text" not in invalid.text


def test_risk_review_limit_is_configurable_and_fail_closed(monkeypatch):
    monkeypatch.setenv("RISK_RECEIPT_LIMIT_CENTS", "1")
    with TestClient(create_risk_app()) as client:
        zero = client.post(
            "/v1/review",
            json={"kind": "receipt", "rows": [{"id": "r0", "unit_price_cents": 0}]},
        )
        assert zero.status_code == 200
        assert zero.json()["status"] == "manual_review"
        assert zero.json()["threshold_cents"] == 1
        one = client.post(
            "/v1/review",
            json={"kind": "receipt", "rows": [{"id": "r1", "unit_price_cents": 1}]},
        )
        assert one.status_code == 200
        assert one.json()["status"] == "warning"

    for invalid in ("0", "-1", "abc", "1000000000000"):
        monkeypatch.setenv("RISK_RECEIPT_LIMIT_CENTS", invalid)
        with pytest.raises(ValueError, match="RISK_RECEIPT_LIMIT_CENTS"):
            create_risk_app()


def test_ocr_auth_schema_and_no_store_contract():
    with TestClient(ocr_app.create_app(token=TOKEN, engine_factory=FakeEngine)) as client:
        assert client.get("/healthz").json() == {"status": "ready"}
        assert client.get("/openapi.json", headers=AUTH).status_code == 404
        assert client.post("/v1/recognize", json=ocr_payload()).status_code == 401
        assert client.post(
            "/v1/recognize", json=ocr_payload(), headers={"Authorization": "Bearer wrong"}
        ).status_code == 401
        assert client.post(
            f"/v1/recognize?token={TOKEN}", json=ocr_payload()
        ).status_code == 401
        assert client.post(
            "/v1/recognize", content=b"not-json", headers=AUTH
        ).status_code == 415

        response = client.post("/v1/recognize", json=ocr_payload(), headers=AUTH)
        assert response.status_code == 200
        assert response.headers["Cache-Control"] == "no-store"
        body = response.json()
        assert body["schema_version"] == "paddle-ocr-v1"
        assert body["engine"] == "paddleocr"
        assert body["engine_version"] == ENGINE_VERSION
        assert body["model"] == MODEL
        assert isinstance(body["elapsed_ms"], int)
        assert body["pages"][0]["width"] == 320
        assert body["pages"][0]["height"] == 100
        assert body["pages"][0]["blocks"] == [{
            "id": "p1-b1",
            "text": "税额 69.88",
            "score": 0.98,
            "polygon": [[2.0, 3.0], [90.0, 3.0], [90.0, 20.0], [2.0, 20.0]],
        }]


def test_ocr_rejects_bad_inputs_without_echoing_payload(monkeypatch):
    with TestClient(ocr_app.create_app(token=TOKEN, engine_factory=FakeEngine)) as client:
        bad_page = client.post(
            "/v1/recognize", json=ocr_payload(page=True), headers=AUTH
        )
        assert bad_page.status_code == 422
        assert bad_page.json() == {"detail": "Invalid OCR request"}
        assert "base64" not in bad_page.text

        remote = client.post(
            "/v1/recognize",
            json=ocr_payload(image_data_url="https://private.example/image.png"),
            headers=AUTH,
        )
        assert remote.status_code == 422
        assert "private.example" not in remote.text

        unknown = client.post(
            "/v1/recognize",
            json={**ocr_payload(), "url": "https://private.example"},
            headers=AUTH,
        )
        assert unknown.status_code == 422
        assert "private.example" not in unknown.text

        monkeypatch.setattr(ocr_app, "MAX_BODY_BYTES", 20)
        assert client.post(
            "/v1/recognize", json=ocr_payload(), headers=AUTH
        ).status_code == 413


def test_ocr_provider_failure_is_sanitized_and_slot_released():
    engine = FlakyEngine()
    with TestClient(ocr_app.create_app(token=TOKEN, engine_factory=lambda: engine)) as client:
        failed = client.post("/v1/recognize", json=ocr_payload(), headers=AUTH)
        assert failed.status_code == 502
        assert failed.json() == {"detail": "OCR recognition failed"}
        assert "confidential-contract-text" not in failed.text

        engine.fail = False
        recovered = client.post("/v1/recognize", json=ocr_payload(), headers=AUTH)
        assert recovered.status_code == 200
        assert recovered.json()["pages"][0]["blocks"][0]["id"] == "p1-b1"
