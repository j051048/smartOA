"""Local supplemental extraction, using the same page reader as contract review."""
import hashlib
import json
import sys

from .contract_pages import MAX_PAGES, read_pages
from .contract_worker import MAX_DOCUMENT
from .finance_fields import _box
from .joint_fields import extract
from .recognize import RecognitionError, _quiet_worker


def report(data: bytes, engine: str, pages: list):
    if not 1 <= len(pages) <= MAX_PAGES or not engine or len(engine) > 160:
        raise RecognitionError("document_invalid")
    fields = extract(pages)
    # As in contract_worker.verify, distrust any location that no longer
    # corresponds to its exact original occurrence, even on repeated pages.
    for ref in fields["evidence"]:
        p, line = ref["page"], ref["line"]
        if not 1 <= p <= len(pages) or not 1 <= line <= len(pages[p-1]["lines"]):
            raise RecognitionError("invalid_evidence")
        page = pages[p-1]
        source = page["lines"][line-1]
        score = source.get("confidence", 1 if page["method"] == "text" else 0)
        if (page["page"] != p or ref["text"] != source["text"] or score != ref["confidence"]
                or _box(source.get("box")) != tuple(ref["box"])):
            raise RecognitionError("invalid_evidence")
    return {"engine": engine, "pages": len(pages), "digest": hashlib.sha256(data).hexdigest(), "fields": fields}


def run(data: bytes, mode="read"):
    if mode != "read" or len(data) < 12:
        raise RecognitionError("document_invalid")
    if len(data) > MAX_DOCUMENT:
        raise RecognitionError("document_too_large")
    try:
        return report(data, *read_pages(data))
    except RecognitionError:
        raise
    except ImportError:
        raise RecognitionError("document_unavailable") from None
    except Exception:
        raise RecognitionError("document_invalid") from None


def main():
    try:
        with _quiet_worker():
            mode = sys.argv[1] if len(sys.argv) == 2 else ""
            result = run(sys.stdin.buffer.read(MAX_DOCUMENT + 1), mode)
            payload = json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except RecognitionError as exc:
        payload = json.dumps({"error": exc.code}).encode()
    except Exception:
        payload = b'{"error":"recognition_failed"}'
    sys.stdout.buffer.write(payload)


if __name__ == "__main__":
    main()
