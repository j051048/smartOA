"""Compare local, approved samples with human labels. Emit counts only, never invoice text."""
from __future__ import annotations

import json
import subprocess
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HEAD = {"kind", "number", "invoiceCode", "date", "buyer", "seller", "netCents", "taxCents", "totalCents"}
DETAIL = {"name", "quantity", "unitPrice", "amountCents", "taxRate", "taxCents"}


def check_sample(sample, directory):
    name, expected = sample["file"], sample["expected"]
    if (not isinstance(name, str) or any(c in name for c in ("/", "\\", ":")) or Path(name).name != name
            or not name.lower().endswith((".pdf", ".png", ".jpg", ".jpeg"))):
        raise ValueError
    path = (directory / name).resolve()
    if path.parent != directory or not path.is_file():
        raise ValueError
    if expected.get("kind") not in ("invoice", "receipt") or set(expected) - HEAD - {"lines"}:
        raise ValueError
    if "lines" in expected and (not isinstance(expected["lines"], list) or any(
        not isinstance(row, dict) or not row or set(row) - DETAIL for row in expected["lines"]
    )):
        raise ValueError
    # Match the server's upload limit. Do not pass the original filename to the worker.
    with path.open("rb") as stream:
        data = stream.read(5 * 1024 * 1024 + 1)
    try:
        proc = subprocess.run([sys.executable, "-B", "-m", "services.risk.finance_worker", "voucher"],
                              input=data, capture_output=True, timeout=110, cwd=ROOT)
        result = json.loads(proc.stdout) if proc.returncode == 0 else {}
    except (ValueError, subprocess.TimeoutExpired):
        result = {}
    return expected, result if isinstance(result, dict) else {}


def evaluate(manifest):
    samples = json.loads(manifest.read_text(encoding="utf-8-sig"))
    if not isinstance(samples, list) or not samples:
        raise ValueError
    hits, totals = Counter(), Counter()
    stats = dict.fromkeys(("documents", "failed", "expectedRows", "shortBy", "extraBy"), 0)
    for sample in samples:
        expected, result = check_sample(sample, manifest.parent)
        stats["documents"] += 1
        if "kind" not in result:
            stats["failed"] += 1
        comparisons = [("header", expected, result)]
        if "lines" in expected:
            rows = result.get("lines", [])
            count = len(expected["lines"])
            stats["expectedRows"] += count
            stats["shortBy"] += max(0, count - len(rows))
            stats["extraBy"] += max(0, len(rows) - count)
            comparisons.extend(("row", row, rows[i] if i < len(rows) else {})
                               for i, row in enumerate(expected["lines"]))
        for group, label, actual in comparisons:
            for key in label.keys() - {"lines"}:
                field = group + "." + key
                totals[field] += 1
                if key in actual and label[key] == actual[key] and type(label[key]) is type(actual[key]):
                    hits[field] += 1
    fields = {name: {"matched": hits[name], "checked": totals[name]} for name in sorted(totals)}
    checked, matched = sum(totals.values()), sum(hits.values())
    return {**stats, "checked": checked, "matched": matched,
            "accuracyPercent": round(100 * matched / checked, 2) if checked else None, "fields": fields}, hits == totals and not any(stats[k] for k in ("shortBy", "extraBy", "failed"))


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python -B scripts/verify-vouchers.py /path/to/labels.json")
    try:
        report, passed = evaluate(Path(sys.argv[1]).resolve())
    except (TypeError, KeyError, ValueError, AttributeError, OSError, subprocess.SubprocessError):
        print("Unable to evaluate. Check the local labels, sample directory and OCR environment.", file=sys.stderr)
        sys.exit(2)
    print(json.dumps(report, ensure_ascii=True, indent=2))
    sys.exit(0 if passed else 1)
