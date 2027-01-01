"""Feed the two reviewers from the same PDF or OCR pass. Keep the finance CLI compatible."""
import hashlib
import json
import os
import re
import struct
import sys

from .finance_worker import MAX_BYTES, MAX_RESPONSE, analyse
from .recognize import RecognitionError, _engine, _quiet_worker, recognize_bytes

MAX_BATCH = 6
FRAME = struct.Struct(">IB")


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


def _response(data, declared):
    try:
        result = pair(data, declared)
        response = json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8")
        if len(response) > MAX_RESPONSE:
            return b'{"error":"document_too_large"}', False
        # Only a successful, complete inference merits keeping the local model.
        return response, "joint" in result and _engine.cache_info().currsize > 0
    except RecognitionError as e:
        return json.dumps({"error": e.code}).encode(), False
    except Exception:
        return b'{"error":"recognition_failed"}', False


def _serve_one(source, destination, last):
    # Locals, including raw bytes and evidence, expire before waiting for another job.
    header = source.read(FRAME.size)
    if len(header) != FRAME.size:
        return False
    size, name_size = FRAME.unpack(header)
    if not 12 <= size <= MAX_BYTES or not 1 <= name_size <= 32:
        return False
    name = source.read(name_size)
    if name not in (b"invoice", b"receipt", b"voucher"):
        return False
    data = source.read(size)
    if len(data) != size:
        return False
    response, warm = _response(data, name.decode("ascii"))
    keep = warm and not last
    destination.write(FRAME.pack(len(response), keep))
    destination.write(hashlib.sha256(data).digest())
    destination.write(response)
    destination.flush()
    return keep


def _serve(source, destination):
    for index in range(MAX_BATCH):
        if not _serve_one(source, destination, index + 1 == MAX_BATCH):
            break


if __name__ == "__main__":
    if sys.argv[1:] == ["--batch"]:
        # A private response pipe keeps native library output out of every frame.
        with os.fdopen(os.dup(1), "wb") as out, _quiet_worker():
            _serve(sys.stdin.buffer, out)
    else:
        with _quiet_worker():
            declared = sys.argv[1] if len(sys.argv) == 2 else ""
            response, _ = _response(sys.stdin.buffer.read(MAX_BYTES + 1), declared)
        sys.stdout.buffer.write(response)
