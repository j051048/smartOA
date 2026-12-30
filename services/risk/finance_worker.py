"""One bounded, local document per subprocess. Only evidence enters the response."""
import hashlib
import json
import os
import re
import sys
import unicodedata

MAX_BYTES = 5 * 1024 * 1024
MAX_RESPONSE = 2 * 1024 * 1024


# Copied from nexus-ai-command / nexus_backend/app/services/artifact_export_validation.py.
def _normalize(text: str) -> str:
    text = unicodedata.normalize("NFKC", text).replace("\u2212", "-")
    return "".join(
        char
        for char in text
        if char.isalnum()
        or char in ".+-/%<>=\u2264\u2265\u00b1\u00b0~\u00a5\uffe5$\u20ac\u00a3"
    )


def _anchored(result, pages):
    """Bind each quote before returning it, as in contract_worker.verify.

    A folded table item can span several OCR rows. Its location is the union
    of those exact cells, starting at the first source line, never a text search.
    """
    from .finance_fields import _rows

    if any(page["page"] != i for i, page in enumerate(pages, 1)):
        return False
    sources = {(r.page, r.line, r.raw, r.score, r.box) for page in pages for r in _rows(page)
               if r.box and 0 <= r.score <= 1}
    for key, quote in (("evidence", "text"), ("lines", "evidence")):
        for ref in result[key]:
            if (not ref["box"] or
                    (ref["page"], ref["line"], ref[quote], ref["confidence"], tuple(ref["box"])) not in sources):
                return False
            if key == "evidence" and ref["value"] not in ref[quote]:
                return False
    return True


def analyse(document: dict, declared: str) -> dict:
    from .finance_fields import extract

    pages = document["pages"]
    if not 1 <= len(pages) <= 6 or len(document["engine"]) > 160:
        return {"error": "document_invalid"}
    texts = ["\n".join(line["text"] for line in page["lines"]) for page in pages]
    if any(len(text) > 40000 for text in texts):
        return {"error": "document_too_large"}
    blank = not any(text.strip() for text in texts)
    if blank and declared not in ("invoice", "receipt"):
        return {"error": "no_text"}
    result = extract(pages, declared)
    for page, text in zip(pages, texts):
        if not blank and not text.strip():
            result["issues"].append({"code": "empty_page", "page": page["page"],
                                     "message": "此页未识别到文字，请对照原件核实。"})
    content = _normalize("\n".join(texts))
    # Short headings and empty forms are not useful re-encoding signals.
    comparable = len(content) >= 30 and sum(ch.isdigit() for ch in content) >= 6
    digest = hashlib.sha256(content.encode("utf-8")).hexdigest() if comparable else None
    if len(result["lines"]) > 500 or len(result["evidence"]) > 1000:
        return {"error": "document_too_large"}
    if not _anchored(result, pages):
        return {"error": "invalid_evidence"}
    return {**result, "engine": document["engine"], "pages": len(pages), "textDigest": digest}


def run() -> dict:
    if len(sys.argv) != 2 or not re.fullmatch(r"[a-z][a-z0-9_]{1,31}", sys.argv[1]):
        return {"error": "document_invalid"}
    body = sys.stdin.buffer.read(MAX_BYTES + 1)
    if not 12 <= len(body) <= MAX_BYTES:
        return {"error": "document_invalid"}
    from .recognize import RecognitionError, recognize_bytes
    try:
        return analyse(recognize_bytes(body), sys.argv[1])
    except RecognitionError as error:
        return {"error": error.code}


if __name__ == "__main__":
    # Isolate the JSON pipe from native inference library logging.
    stream = os.dup(1)
    os.dup2(2, 1)
    try:
        payload = json.dumps(run(), ensure_ascii=False, allow_nan=False).encode("utf-8")
        if len(payload) > MAX_RESPONSE:
            payload = b'{"error":"document_too_large"}'
    except Exception:
        payload = b'{"error":"recognition_failed"}'
    with os.fdopen(stream, "wb") as response:
        response.write(payload)
