"""Verify the byte-for-byte snapshot without accessing the source project."""

from hashlib import sha256
import json
from pathlib import Path


def main() -> None:
    here = Path(__file__).resolve().parent
    repo = here.parents[1]
    roots = (repo / "services/paddle_ocr", here / "reference")
    files = json.loads((here / "manifest.json").read_text(encoding="utf-8"))["files"]
    seen = set()
    for record in files:
        name = record["path"]
        path = (repo / name).resolve()
        if path in seen or not any(path.is_relative_to(root) for root in roots):
            raise SystemExit(f"Invalid snapshot path: {name}")
        if not path.is_file():
            raise SystemExit(f"Missing: {name}")
        data = path.read_bytes()
        if len(data) != record["bytes"] or sha256(data).hexdigest() != record["sha256"]:
            raise SystemExit(f"Source snapshot changed: {name}")
        seen.add(path)
    if not seen:
        raise SystemExit("Empty snapshot")
    print(f"Verified {len(seen)} local source files.")


if __name__ == "__main__":
    main()
