from __future__ import annotations

import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from services.risk.app import MAX_BODY_BYTES, MAX_CENTS, create_app

THRESHOLD = 100_000
PREVIEW_MAX = 99_999_999_999


@pytest.fixture
def client(monkeypatch):
    monkeypatch.delenv("RISK_RECEIPT_LIMIT_CENTS", raising=False)
    with TestClient(create_app()) as local:
        yield local


def receipt_rows(count):
    return [{"id": f"row-{i:03d}", "unit_price_cents": THRESHOLD + (i % 2)} for i in range(count)]


def test_receipt_row_count_boundary_500_accepted_501_rejected(client):
    ok = client.post("/v1/review", json={"kind": "receipt", "rows": receipt_rows(500)})
    assert ok.status_code == 200
    body = ok.json()
    assert body["status"] == "warning"
    assert len(body["findings"]) == 500
    too_many = client.post("/v1/review", json={"kind": "receipt", "rows": receipt_rows(501)})
    assert too_many.status_code == 422
    assert too_many.json() == {"detail": "invalid_review_request"}


def test_row_id_length_alphabet_and_uniqueness(client):
    for good in ["a" * 64, "A.b_c-09", "1", "  trimmed  "]:
        response = client.post("/v1/review", json={"kind": "receipt", "rows": [{"id": good, "unit_price_cents": 1}]})
        assert response.status_code == 200, good
    for bad in ["", "a" * 65, "has space", "中文", "semi;colon", "../etc", "*/"]:
        response = client.post("/v1/review", json={"kind": "receipt", "rows": [{"id": bad, "unit_price_cents": 1}]})
        assert response.status_code == 422, bad
        assert response.json() == {"detail": "invalid_review_request"}
    duplicate = client.post("/v1/review", json={"kind": "receipt", "rows": [
        {"id": "same", "unit_price_cents": 1}, {"id": " same ", "unit_price_cents": 2},
    ]})
    assert duplicate.status_code == 422


def test_money_boundary_accepts_max_and_rejects_above_or_missing(client):
    max_rows = [{"id": "max", "unit_price_cents": MAX_CENTS - 1}, {"id": "none", "unit_price_cents": None}]
    ok = client.post("/v1/review", json={"kind": "receipt", "rows": max_rows})
    assert ok.status_code == 200
    assert ok.json()["status"] == "warning"
    at_max = client.post("/v1/review", json={"kind": "receipt", "rows": [{"id": "at-max", "unit_price_cents": MAX_CENTS}]})
    assert at_max.status_code == 200
    assert at_max.json()["status"] == "warning"
    assert at_max.json()["findings"][0]["code"] == "unit_price_at_or_above_limit"
    over = client.post("/v1/review", json={"kind": "receipt", "rows": [{"id": "over", "unit_price_cents": MAX_CENTS + 1}]})
    assert over.status_code == 422
    assert PREVIEW_MAX < MAX_CENTS
    preview_max = client.post("/v1/receipt-preview", json={"threshold_cents": PREVIEW_MAX, "unit_price_cents": PREVIEW_MAX})
    assert preview_max.status_code == 200
    assert preview_max.json()["status"] == "warning"
    preview_below = client.post("/v1/receipt-preview", json={"threshold_cents": PREVIEW_MAX, "unit_price_cents": PREVIEW_MAX - 1})
    assert preview_below.status_code == 200
    assert preview_below.json()["status"] == "manual_review"
    assert preview_below.json()["findings"] == []
    assert client.post("/v1/receipt-preview", json={"threshold_cents": PREVIEW_MAX + 1}).status_code == 422
    assert client.post("/v1/receipt-preview", json={"unit_price_cents": MAX_CENTS}).status_code == 422
    assert len(MAX_CENTS.__str__()) == 12


def test_contract_pages_and_quote_boundaries(client):
    pages = [{"page": n, "text": f"第{n}页验收条款。"} for n in range(1, 31)]
    quotes = [{"page": 1 + (i % 30), "quote": "验收条款"} for i in range(100)]
    ok = client.post("/v1/review", json={"kind": "contract", "pages": pages, "quotes": quotes})
    assert ok.status_code == 200
    assert ok.json()["findings"] == []
    assert ok.json()["matched_quotes"] == 100
    not_found = [{"page": 1, "quote": "不存在的条款"}, {"page": 1, "quote": "验收条款"}]
    missing = client.post("/v1/review", json={"kind": "contract", "pages": pages, "quotes": not_found})
    assert missing.status_code == 200
    assert missing.json()["findings"] == [{"code": "quote_not_found", "page": 1, "quote_index": 0}]
    ambiguous_pages = [{"page": 1, "text": "验收条款与验收条款"}]
    ambiguous_quotes = [{"page": 1, "quote": "验收条款"}]
    ambiguous = client.post("/v1/review", json={"kind": "contract", "pages": ambiguous_pages, "quotes": ambiguous_quotes})
    assert ambiguous.status_code == 200
    assert ambiguous.json()["findings"] == [{"code": "ambiguous_quote", "page": 1, "quote_index": 0}]
    for mutate in (
        lambda data: data["pages"].append({"page": 31, "text": "x"}),
        lambda data: data["quotes"].append({"page": 1, "quote": "验收条款"}),
        lambda data: data["pages"][0].update(page=10001),
        lambda data: data["pages"][0].update(page=0),
        lambda data: data["pages"].append({"page": 1, "text": "dup"}),
    ):
        data = {"kind": "contract", "pages": pages, "quotes": quotes}
        mutate(data)
        assert client.post("/v1/review", json=data).status_code == 422


@pytest.mark.parametrize("value", ["", "0", "-1", "+1", " 100", "100 ", "1.5", "1e3", "１２３", "abc", "0000000000000"])
def test_threshold_environment_rejects_malformed_values(monkeypatch, value):
    monkeypatch.setenv("RISK_RECEIPT_LIMIT_CENTS", value)
    with pytest.raises(ValueError):
        create_app()


@pytest.mark.parametrize("value", ["1", "999999999999"])
def test_threshold_environment_accepts_boundary_values(monkeypatch, value):
    monkeypatch.setenv("RISK_RECEIPT_LIMIT_CENTS", value)
    with TestClient(create_app()) as local:
        response = local.post("/v1/review", json={"kind": "receipt", "rows": [{"id": "r", "unit_price_cents": int(value) - 1}]})
        assert response.status_code == 200
        assert response.json()["threshold_cents"] == int(value)


def test_unknown_routes_and_methods_fail_without_server_errors(client):
    assert client.get("/v1/does-not-exist").status_code == 404
    assert client.put("/v1/review", json={}).status_code == 405
    assert client.get("/v1/review").status_code == 405
    response = client.post("/v1/review", content="{broken json", headers={"Content-Type": "application/json"})
    assert response.status_code == 422
    assert response.json() == {"detail": "invalid_review_request"}
    assert "broken" not in response.text


def test_validation_errors_never_echo_attacker_controlled_values(client):
    marker = "PRIVATE-MARKER-9f2c"
    for payload in (
        {"kind": "receipt", "rows": [{"id": marker, "unit_price_cents": "not-money"}]},
        {"kind": "receipt", "rows": [{"id": marker, "unit_price_cents": 1, "extra": {"secret": marker}}]},
        {"kind": "receipt", "unknown": marker},
        {"kind": marker},
    ):
        response = client.post("/v1/review", json=payload)
        assert response.status_code == 422
        assert response.json() == {"detail": "invalid_review_request"}
        assert marker not in response.text
    huge = client.post("/v1/review", json={"kind": "receipt", "rows": [{"id": "x", "unit_price_cents": 1}], "padding": "y" * (MAX_BODY_BYTES + 1)})
    assert huge.status_code == 413
    assert huge.json() == {"detail": "request_too_large"}


def test_concurrent_requests_are_isolated_and_deterministic(client):
    payload = {"kind": "receipt", "rows": receipt_rows(40)}
    expected = client.post("/v1/review", json=payload).json()

    def worker(n):
        with TestClient(create_app()) as local:
            for i in range(8):
                response = local.post("/v1/review", json={"kind": "receipt", "rows": [{"id": f"t{n}-{i}", "unit_price_cents": THRESHOLD + n}]})
                assert response.status_code == 200
                assert response.json()["threshold_cents"] == THRESHOLD
            response = local.post("/v1/review", json=payload)
            assert response.status_code == 200
            return response.json() == expected

    with ThreadPoolExecutor(max_workers=6) as pool:
        assert all(pool.map(worker, range(12)))


def test_max_size_review_performance_and_repeatability(client):
    payload = {"kind": "receipt", "rows": receipt_rows(500)}
    warm = client.post("/v1/review", json=payload)
    assert warm.status_code == 200
    first = warm.json()
    start = time.perf_counter()
    for _ in range(10):
        response = client.post("/v1/review", json=payload)
        assert response.status_code == 200
        assert response.json() == first
    elapsed = time.perf_counter() - start
    assert elapsed < 8.0, f"10 max-size reviews took {elapsed:.2f}s"
    assert len(first["findings"]) == 500
    assert first["threshold_cents"] == THRESHOLD
