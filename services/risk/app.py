"""Internal, stateless checks. No recognition, approvals or outbound requests."""

import os
from typing import Annotated, Literal

from fastapi import APIRouter, Body, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field, model_validator

MAX_BODY_BYTES = 512 * 1024
MAX_CENTS = 999_999_999_999
PageNumber = Annotated[int, Field(ge=1, le=10_000)]


class Input(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", str_strip_whitespace=True)


class Row(Input):
    id: str = Field(pattern=r"^[a-zA-Z0-9_.-]{1,64}$")
    unit_price_cents: int | None = Field(default=None, ge=0, le=MAX_CENTS)


class Receipt(Input):
    kind: Literal["receipt"]
    rows: list[Row] = Field(default_factory=list, max_length=500)

    @model_validator(mode="after")
    def unique_ids(self):
        if len({row.id for row in self.rows}) != len(self.rows):
            raise ValueError("duplicate row id")
        return self


class Page(Input):
    page: PageNumber
    text: str = Field(min_length=1, max_length=30_000)


class Quote(Input):
    page: PageNumber
    quote: str = Field(min_length=1, max_length=1000)


class Contract(Input):
    kind: Literal["contract"]
    pages: list[Page] = Field(default_factory=list, max_length=30)
    quotes: list[Quote] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def unique_pages(self):
        if len({item.page for item in self.pages}) != len(self.pages):
            raise ValueError("duplicate page number")
        return self


class Finding(BaseModel):
    code: Literal[
        "missing_rows", "missing_unit_price", "unit_price_at_or_above_limit", "line_amount_at_or_above_limit",
        "missing_quotes", "missing_page", "quote_not_found", "ambiguous_quote",
    ]
    row_id: str | None = None
    page: int | None = None
    quote_index: int | None = None


class Review(BaseModel):
    kind: Literal["receipt", "contract"]
    status: Literal["warning", "manual_review"] = "manual_review"
    requires_manual_review: Literal[True] = True
    findings: list[Finding] = Field(default_factory=list)
    threshold_cents: int | None = None
    matched_quotes: int | None = None


def check_receipt(data: Receipt, threshold: int) -> Review:
    result = Review(kind=data.kind, threshold_cents=threshold)
    if not data.rows:
        result.findings.append(Finding(code="missing_rows"))
    for row in data.rows:
        if row.unit_price_cents is None:
            result.findings.append(Finding(code="missing_unit_price", row_id=row.id))
        elif row.unit_price_cents >= threshold:
            result.status = "warning"
            result.findings.append(Finding(code="unit_price_at_or_above_limit", row_id=row.id))
    return result


def check_contract(data: Contract) -> Review:
    # The caller provides both sides. An exact match alone is not proof of provenance.
    pages = {item.page: item.text for item in data.pages}
    result = Review(kind=data.kind, matched_quotes=0)
    if not data.quotes:
        result.findings.append(Finding(code="missing_quotes"))
    for i, ref in enumerate(data.quotes):
        text = pages.get(ref.page)
        if text is None:
            code = "missing_page"
        elif (start := text.find(ref.quote)) == -1:
            code = "quote_not_found"
        elif text.find(ref.quote, start + 1) != -1:
            code = "ambiguous_quote"
        else:
            result.matched_quotes += 1
            continue
        result.findings.append(Finding(code=code, page=ref.page, quote_index=i))
    return result


class BoundedJSONRoute(APIRoute):
    """Require a bounded, fixed-size JSON request on this internal endpoint."""

    def get_route_handler(self):
        handle = super().get_route_handler()

        async def bounded(request: Request):
            media = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
            if media != "application/json":
                return JSONResponse({"detail": "json_required"}, 415)
            length = request.headers.get("content-length", "")
            if not length.isascii() or not length.isdecimal():
                return JSONResponse({"detail": "content_length_required"}, 411)
            if len(length) > 10 or int(length) > MAX_BODY_BYTES:
                return JSONResponse({"detail": "request_too_large"}, 413)
            return await handle(request)

        return bounded


router = APIRouter(route_class=BoundedJSONRoute)


class PricePreview(Input):
    unit_price_cents: int = Field(ge=1, le=99_999_999_999)
    threshold_cents: int = Field(ge=1, le=99_999_999_999)


class LineAmountPreview(Input):
    line_amount_cents: int = Field(ge=1, le=99_999_999_999)
    threshold_cents: int = Field(ge=1, le=99_999_999_999)


@router.post("/v1/receipt-preview", response_model=Review, response_model_exclude_none=True)
def price_preview(data: PricePreview | LineAmountPreview):
    # Stateless trial. Only Java selects a saved policy for an actual submission.
    if isinstance(data, LineAmountPreview):
        result = Review(kind="receipt", threshold_cents=data.threshold_cents)
        if data.line_amount_cents >= data.threshold_cents:
            result.status = "warning"
            result.findings.append(Finding(code="line_amount_at_or_above_limit", row_id="sample"))
        return result
    row = Row(id="sample", unit_price_cents=data.unit_price_cents)
    return check_receipt(Receipt(kind="receipt", rows=[row]), data.threshold_cents)


@router.post("/v1/review", response_model=Review, response_model_exclude_none=True)
def review(request: Request, data: Annotated[Receipt | Contract, Body(discriminator="kind")]):
    if isinstance(data, Receipt):
        return check_receipt(data, request.app.state.threshold)
    return check_contract(data)


def create_app() -> FastAPI:
    limit = os.getenv("RISK_RECEIPT_LIMIT_CENTS", "100000")
    if not limit.isascii() or not limit.isdecimal() or len(limit) > 12 or int(limit) < 1:
        raise ValueError("RISK_RECEIPT_LIMIT_CENTS must be a positive integer of at most 12 digits")
    application = FastAPI(title="校园办公 · 风险复核", version="0.1.0")
    application.state.threshold = int(limit)
    application.include_router(router)

    @application.exception_handler(RequestValidationError)
    async def invalid_input(_request: Request, _error: RequestValidationError):
        # Pydantic errors can otherwise echo confidential text from the input.
        return JSONResponse({"detail": "invalid_review_request"}, 422)

    @application.get("/health")
    def health():
        return {"status": "ok", "mode": "manual_review", "model_configured": False}

    return application


app = create_app()
