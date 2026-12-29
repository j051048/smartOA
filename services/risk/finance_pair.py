"""Feed the two reviewers from the same PDF or OCR pass. Keep the finance CLI compatible."""
import json
import re
import sys

from .finance_worker import MAX_BYTES, MAX_RESPONSE, analyse
from .recognize import RecognitionError, _quiet_worker, recognize_bytes


def pair(data, declared):
    if not 12 <= len(data) <= MAX_BYTES or not re.fullmatch(r"[a-z][a-z0-9_]{1,31}", declared):
        raise RecognitionError("document_invalid")
    source = recognize_bytes(data)
    primary = analyse(source, declared)
    if "error" in primary:
        return primary
    try:
        from .joint_worker import report
        joint = report(data, source["engine"], source["pages"])
        if len(json.dumps([primary, joint], ensure_ascii=False).encode("utf-8")) < MAX_RESPONSE - 100:
            return {**primary, "joint": joint}
    except Exception:
        # Independent retry is handled by the joint queue. Do not lose the finance result.
        pass
    return primary


if __name__ == "__main__":
    try:
        with _quiet_worker():
            result = pair(sys.stdin.buffer.read(MAX_BYTES + 1), sys.argv[1])
            response = json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except RecognitionError as e:
        response = json.dumps({"error": e.code}).encode()
    except Exception:
        response = b'{"error":"recognition_failed"}'
    sys.stdout.buffer.write(response if len(response) <= MAX_RESPONSE else b'{"error":"document_too_large"}')
