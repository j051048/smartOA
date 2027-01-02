"""Local acceptance against independently labelled documents. Never print source values."""
import argparse
import hashlib
import json
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parents[1]
COMMON = {"kind", "date", "buyer", "seller"}
LINE = {"name", "quantity", "unitPriceCents", "amountCents", "taxCents", "taxRate"}
FIELDS = COMMON | {"number", "invoiceCode", "netCents", "taxCents", "totalCents", "lineCount"}
CONTRACT = COMMON | {"partyA", "partyB", "project", "amountCents", "schoolRole"}
JOINT = {"joint." + field for field in COMMON | {"amountCents"}}


def recognize(raw, kind):
    from services.risk import contract_agent, contract_pages, contract_worker, finance_pair, joint_worker
    from services.risk.recognize import _quiet_worker

    if not 12 <= len(raw) <= contract_worker.MAX_DOCUMENT:
        raise ValueError("size")
    if kind == "contract":
        with _quiet_worker():
            engine, pages = contract_pages.read_pages(raw)
        analysis = contract_agent.analyze(pages)
        contract_worker.verify(analysis, pages)
        joint = joint_worker.report(raw, engine, pages)["fields"]
        suggestions = contract_worker.scan_fields(pages, analysis, joint)
        observed = {k: analysis[k] for k in ("partyA", "partyB", "amountCents", "schoolRole")}
        observed.update({k: joint.get(k) for k in COMMON})
        observed["project"] = next((x["value"] for x in suggestions if x["field"] == "project"), None)
    else:
        bill = finance_pair.pair(raw, kind)
        if "error" in bill:
            raise ValueError("recognition")
        observed = {k: bill.get(k) for k in FIELDS}
        observed["lineCount"] = len(bill["lines"])
        for i, row in enumerate(bill["lines"], 1):
            observed.update({f"line.{i}.{k}": row.get(k) for k in LINE})
        joint = bill.get("joint", {}).get("fields", {})
    observed.update({"joint." + k: v for k, v in joint.items() if "joint." + k in JOINT})
    return observed


def validate(kind, expected):
    if kind not in ("contract", "invoice", "receipt") or not isinstance(expected, dict) or not expected:
        raise ValueError("sample")
    for key, value in expected.items():
        line = key.split(".")
        item = (kind != "contract" and len(line) == 3 and line[0] == "line" and line[1].isdecimal()
                and str(int(line[1])) == line[1] and 1 <= int(line[1]) <= 500 and line[2] in LINE)
        if not item and key not in (CONTRACT if kind == "contract" else FIELDS) | JOINT:
            raise ValueError("field")
        if key.endswith("Cents") or key == "lineCount":
            if type(value) is not int:
                raise ValueError("number")
        elif not isinstance(value, str) or not value.strip():
            raise ValueError("empty")


def score(kind, expected, observed):
    validate(kind, expected)
    missing = sorted(k for k in expected if observed.get(k) in (None, ""))
    wrong = sorted(k for k, v in expected.items() if k not in missing and observed[k] != v)
    return dict(kind=kind, total=len(expected), matched=len(expected)-len(missing)-len(wrong),
                missing=missing, wrong=wrong)


def evaluate(manifest):
    manifest = manifest.resolve(strict=True)
    labels = json.loads(manifest.read_text(encoding="utf-8-sig"))
    if not isinstance(labels, list) or not 1 <= len(labels) <= 100:
        raise ValueError("manifest")
    seen, results = set(), []
    for entry in labels:
        kind, expected = entry["kind"], entry["expected"]
        validate(kind, expected)
        name = entry["file"]
        if not isinstance(name, str) or not name or any(c in name for c in ("/", "\\", ":")):
            raise ValueError("local filename")
        file = manifest.parent / name
        if (file.is_symlink() or not file.is_file() or file.resolve().parent != manifest.parent
                or file.suffix.lower() not in {".jpg", ".jpeg", ".pdf", ".png"}):
            raise ValueError("file")
        with file.open("rb") as stream:
            raw = stream.read(5*1024*1024+1)
        digest = hashlib.sha256(raw).digest()
        if digest in seen:
            raise ValueError("duplicate")
        seen.add(digest)
        try:
            result = score(kind, expected, recognize(raw, kind))
        except Exception:
            result = dict(score(kind, expected, {}), error="unreadable")
        results.append(result)
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    sys.path.insert(0, str(ROOT))
    try:
        samples = evaluate(args.manifest)
    except (ValueError, TypeError, OSError, KeyError):
        sys.exit("Check the manifest, field types and unique local sample files.")
    print(json.dumps(samples, ensure_ascii=True, indent=2))
    sys.exit(int(any(x["matched"] != x["total"] for x in samples)))
