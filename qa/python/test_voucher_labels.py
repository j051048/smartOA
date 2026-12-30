"""The local batch evaluator must count failures and never return source data."""
import json
import runpy
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

evaluate = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts" / "verify-vouchers.py"))["evaluate"]


def test_counts_are_local_to_each_document_and_anonymous(tmp_path, monkeypatch):
    expected = {"kind": "invoice", "number": "26900000000000000001", "lines": [{"name": "标注内容"}]}
    samples = [{"file": str(i) + ".pdf", "expected": expected} for i in range(3)]
    for sample in samples:
        (tmp_path / sample["file"]).write_bytes(b"test")
    manifest = tmp_path / "labels.json"
    manifest.write_text(json.dumps(samples), encoding="utf8")
    results = iter([{**expected, "lines": expected["lines"] * 2}, {**expected, "lines": []}, None])

    def run(args, **kwargs):
        assert all(".pdf" not in arg for arg in args)
        assert kwargs["input"] == b"test"
        item = next(results)
        if item is None:
            raise subprocess.TimeoutExpired(args, 110)
        return SimpleNamespace(returncode=0, stdout=json.dumps(item).encode())

    monkeypatch.setattr(subprocess, "run", run)
    report, passed = evaluate(manifest)
    assert not passed and report["documents"] == 3 and report["failed"] == 1
    assert report["extraBy"] == 1 and report["shortBy"] == 2
    assert report["fields"]["row.name"] == {"matched": 1, "checked": 3}
    assert all(secret not in str(report) for secret in ("标注内容", ".pdf", expected["number"]))


@pytest.mark.parametrize("filename", ["../file.pdf", r"..\file.pdf", r"C:\file.pdf", "//server/share/a.pdf", "file.pdf:x.jpg"])
def test_rejects_nonlocal_sample_paths(tmp_path, filename):
    manifest = tmp_path / "labels.json"
    manifest.write_text(json.dumps([{"file": filename, "expected": {"kind": "receipt"}}]), encoding="utf8")
    with pytest.raises(ValueError):
        evaluate(manifest)
