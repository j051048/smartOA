"""Local child process. The agent has no network tool, API token or approval capability."""
import hashlib
import json
import math
import re
import sys

from .contract_pages import read_pages, render_page
from .recognize import RecognitionError, _quiet_worker

CODES = ("imbalance", "exemption", "payment", "acceptance", "warranty", "jurisdiction")
MAX_DOCUMENT = 5 * 1024 * 1024
MAX_POLICY = 64 * 1024


def verify(analysis, pages):
    """Resolve every quote against its own page and line before showing a highlight."""
    if tuple(f["code"] for f in analysis["findings"]) != CODES:
        raise RecognitionError("invalid_evidence")
    for finding in analysis["findings"]:
        if finding["level"] not in {"high", "medium", "low", "manual"}:
            raise RecognitionError("invalid_evidence")
        if finding["level"] in {"high", "medium"} and not finding["evidence"]:
            raise RecognitionError("invalid_evidence")
        for ref in finding["evidence"]:
            page, line = ref["page"], ref["line"]
            if not 1 <= page <= len(pages) or not 1 <= line <= len(pages[page-1]["lines"]):
                raise RecognitionError("invalid_evidence")
            source = pages[page-1]["lines"][line-1]
            if (page != pages[page-1]["page"] or ref["text"] != source["text"] or
                    ref["box"] != source["box"] or ref["confidence"] != source["confidence"]):
                raise RecognitionError("invalid_evidence")
            x1, y1, x2, y2 = ref["box"]
            if not (0 <= x1 < x2 <= 1 and 0 <= y1 < y2 <= 1 and 0 <= ref["confidence"] <= 1):
                raise RecognitionError("invalid_evidence")


def _unpack(data: bytes):
    """Four big-endian bytes of UTF-8 JSON length, then policy and original bytes."""
    from .contract_agent import Policy

    size = int.from_bytes(data[:4], "big")
    if not 1 <= size <= MAX_POLICY or len(data) < 4 + size:
        raise RecognitionError("invalid_policy")
    try:
        policy = Policy.parse(json.loads(data[4:4 + size].decode("utf-8")))
    except (ValueError, RecursionError):
        raise RecognitionError("invalid_policy") from None
    return policy, data[4 + size:]


def scan_fields(pages, analysis, fields):
    """Draft suggestions share the verified pages. Never infer A/B from procurement roles."""
    from .contract_agent import _compact
    from .finance_fields import MIN_SCORE
    from .joint_fields import BUY, SELL, HEADING, REFERENCE

    if fields["kind"] not in ("contract", "unknown") or any("多类材料" in n for n in fields["notices"]):
        return []
    parties, projects, headings = {}, {}, {}
    for page in pages:
        for line in page["lines"]:
            raw = line["text"]
            text = _compact(raw)
            reliable = line["confidence"] >= MIN_SCORE and len(raw) <= 500
            ref = dict(page=page["page"], text=raw) if reliable else None
            for key, label in (("partyA", "甲方"), ("partyB", "乙方")):
                name = analysis[key]
                if ref and name and label in text and name in text and len(name) <= 100:
                    parties.setdefault(key, dict(field=key, value=name, **ref))
            project = re.match(r"^(?:采购|建设|服务|合同)?项目(?:名称|名)?[:为](.+)", text)
            if project:
                name = project[1].strip("《》")
                valid = re.fullmatch(r"[\u3400-\u9fffA-Za-z0-9()·、/_-]{2,90}", name)
                projects.setdefault(name, ref if valid else None)
            elif len(text) <= 80 and not REFERENCE.search(text) and HEADING["contract"].fullmatch(text):
                name = re.sub(r"(?:合同|协议)书?(?:\([^()]*\))?$", "", text)
                if len(name) >= 2 and name not in {"采购", "服务", "购销", "供货", "买卖", "本合同", "本次采购"}:
                    headings.setdefault(name, ref)
    # Without A/B labels, preserve explicitly named procurement roles. Never use
    # the joint review's school-name heuristic to generate a party suggestion.
    if not analysis["partyA"] and not analysis["partyB"] and fields["kind"] == "contract":
        for source in fields["evidence"]:
            field = source["field"]
            if field not in ("buyer", "seller") or source["confidence"] < MIN_SCORE:
                continue
            text = _compact(source["text"])
            labels = BUY if field == "buyer" else SELL
            if ("甲方" not in text and "乙方" not in text and fields[field]
                    and fields[field] in text and any(label in text for label in labels)):
                parties[field] = dict(field=field, value=fields[field], page=source["page"], text=source["text"])
    result = []
    options = projects or headings
    if len(options) == 1 and (fields["kind"] == "contract" or parties):
        name, ref = next(iter(options.items()))
        if ref:
            result.append(dict(field="project", value=name, **ref))
    return result + list(parties.values())


def run(data: bytes, mode: str):
    include_joint = mode == "joint_policy"
    if include_joint:
        mode = "policy"
    if mode == "policy":
        policy, data = _unpack(data)
    if not 12 <= len(data) <= MAX_DOCUMENT:
        raise RecognitionError("document_too_large")
    if mode.isdecimal():
        return render_page(data, int(mode))
    # Reuse the exact preview renderer, without starting another interpreter per page during final approval.
    batch = re.fullmatch(r"archive:(\d{1,2}):(\d)", mode)
    if batch:
        first, count = map(int, batch.groups())
        if first < 1 or not 1 <= count <= 6 or first + count - 1 > 30:
            raise RecognitionError("document_invalid")
        output = bytearray()
        for number in range(first, first + count):
            try:
                jpeg = render_page(data, number)
            except RecognitionError:
                jpeg = b""
            output.extend(len(jpeg).to_bytes(4, "big"))
            output.extend(jpeg)
        return bytes(output)
    if mode not in ("analyze", "policy"):
        raise RecognitionError("document_invalid")
    from .contract_agent import analyze

    engine, pages = read_pages(data)
    # An OCR polygon can sit slightly outside the scanned paper.
    for page in pages:
        for line in page["lines"]:
            if not all(math.isfinite(x) for x in line["box"]):
                raise RecognitionError("invalid_evidence")
            line["box"] = [min(1, max(0, x)) for x in line["box"]]
    analysis = analyze(pages, policy) if mode == "policy" else analyze(pages)
    verify(analysis, pages)
    report = {"engine": engine, "pages": len(pages), "analysis": analysis,
              "digest": hashlib.sha256(data).hexdigest()}
    payload = json.dumps(report, ensure_ascii=False, allow_nan=False).encode("utf-8")
    if include_joint:
        try:
            from .joint_worker import report as joint_report
            joint = joint_report(data, engine, pages)
            joined = {**report, "joint": joint}
            try:
                joined["scan"] = scan_fields(pages, analysis, joint["fields"])
            except Exception:
                # An optional suggestion must never invalidate a contract or joint review.
                joined["scan"] = []
            extra = json.dumps(joined, ensure_ascii=False, allow_nan=False).encode("utf-8")
            if len(extra) <= 2 * 1024 * 1024:
                return extra
        except Exception:
            # Optional secondary extraction has its own queue and retry policy.
            pass
    if len(payload) > 2 * 1024 * 1024:
        raise RecognitionError("document_too_large")
    return payload


def main():
    try:
        with _quiet_worker():
            mode = sys.argv[1]
            limit = MAX_DOCUMENT + (4 + MAX_POLICY if mode in ("policy", "joint_policy") else 0)
            payload = run(sys.stdin.buffer.read(limit + 1), mode)
    except RecognitionError as e:
        payload = json.dumps({"error": e.code}).encode()
    except Exception:
        payload = b'{"error":"recognition_failed"}'
    sys.stdout.buffer.write(payload)


if __name__ == "__main__":
    main()
