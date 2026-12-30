"""Exercise the standalone archive verifier in memory, without extracting any files."""
import hashlib
import io
import json
from pathlib import Path
import runpy
import stat
import unittest
import warnings
import zipfile

tool = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts" / "verify-archive.py"))
verify, Invalid = tool["verify"], tool["Invalid"]


def sha(data):
    return hashlib.sha256(data).hexdigest()


def encode(obj):
    return json.dumps(obj, ensure_ascii=False).encode()


def pack(files, extra=None):
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in files.items():
            archive.writestr(name, data)
        if extra:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", UserWarning)
                archive.writestr(extra, b"extra")
    result.seek(0)
    return result


def signed(files):
    checks = "".join(f"{sha(data)}  {name}\n" for name, data in files.items() if name != "SHA256SUMS.txt")
    return {**files, "SHA256SUMS.txt": checks.encode()}


class VerifyArchive(unittest.TestCase):
    def setUp(self):
        source = b"%PDF-original%%EOF"
        page = b"\xff\xd8\xffpage\xff\xd9"
        review = encode({"text": "中文原文"})
        cut = review.index("原".encode()) + 1  # Split a multi-byte character.
        self.files = {"index.html": b"<html></html>", "originals/8.pdf": source,
                      "pages/8-1.jpg": page, "reviews.json": review}
        parts = []
        for kind, key, pos, data, mime in [
            ("original", 8, 0, source, "application/pdf"), ("page", 8, 1, page, "image/jpeg"),
            ("reviews", 0, 0, review[:cut], "application/json"), ("reviews", 0, 0, review[cut:], "application/json")
        ]:
            parts.append({"no": len(parts) + 1, "kind": kind, "attachmentId": key, "page": pos,
                          "name": "reviews.json" if not key else "发票.pdf", "mediaType": mime,
                          "size": len(data), "sha256": sha(data)})
        self.manifest = {"format": 1, "revisionId": 42, "archiveNo": "A1", "parts": parts,
                         "claim": {"id": 42, "state": "archived", "archiveNo": "A1",
                                   "attachments": [{"id": 8, "name": "发票.pdf", "size": len(source)}]}}
        self.appendix = {"revisionId": 42, "payments": [{"itemId": 7, "hasReceipt": False, "receiptSha256": ""}]}

    def envelope(self):
        manifest = encode(self.manifest)
        return signed({**self.files, "manifest.json": manifest,
                       "appendix.json": encode({"manifestSha256": sha(manifest), **self.appendix})})

    def test_multipart_json_and_optional_trusted_root(self):
        files = self.envelope()
        root = sha(files["manifest.json"])
        self.assertEqual(root, verify(pack(files)))
        self.assertEqual(root, verify(pack(files), root.upper()))
        with self.assertRaises(Invalid):
            verify(pack(files), "0" * 64)

    def test_three_receipt_types_and_cross_check(self):
        for key, ext in enumerate(("pdf", "png", "jpg"), start=10):
            data = tool["HEADERS"][ext] + b"receipt"
            self.files[f"receipts/{key}.{ext}"] = data
            self.appendix["payments"].append({"itemId": key, "hasReceipt": True, "receiptSha256": sha(data)})
        verify(pack(self.envelope()))
        self.files["receipts/10.pdf"] = b"%PDF-other"
        with self.assertRaises(Invalid):
            verify(pack(self.envelope()))
        self.appendix["payments"][1]["receiptSha256"] = sha(self.files["receipts/10.pdf"])
        self.files["receipts/10.jpg"] = b"\xff\xd8\xffother"
        with self.assertRaises(Invalid):
            verify(pack(self.envelope()))

    def test_recomputed_checksum_list_does_not_hide_changed_evidence(self):
        files = self.envelope()
        for name in ["originals/8.pdf", "pages/8-1.jpg", "reviews.json"]:
            data = files[name]
            with self.subTest(name=name), self.assertRaises(Invalid):
                verify(pack(signed({**files, name: data[:-1] + b"X"})))
        with self.assertRaises(Invalid):
            verify(pack(signed({**files, "reviews.json": files["reviews.json"] + b" "})))
        with self.assertRaises(Invalid):
            verify(pack(signed({**files, "receipts/7.pdf": b"%PDF-extra"})))

    def test_manifest_gaps_interleaving_and_wrong_payment_binding(self):
        parts = self.manifest["parts"]
        parts[3]["no"] = 5
        with self.assertRaises(Invalid):
            verify(pack(self.envelope()))
        parts[3]["no"] = 4
        parts[1], parts[2] = parts[2], parts[1]
        parts[1]["no"], parts[2]["no"] = 2, 3
        with self.assertRaises(Invalid):
            verify(pack(self.envelope()))
        del parts[1]
        parts[1]["no"], parts[2]["no"] = 2, 3
        parts[2]["sha256"] = sha(self.files["reviews.json"])
        parts[2]["size"] = len(self.files["reviews.json"])
        verify(pack(self.envelope()))
        original = self.appendix.copy()
        for key, value in (("revisionId", 43), ("manifestSha256", "0" * 64)):
            self.appendix[key] = value
            with self.subTest(key=key), self.assertRaises(Invalid):
                verify(pack(self.envelope()))
            self.appendix = original.copy()

    def test_checksum_coverage_missing_duplicate_or_malformed(self):
        files = self.envelope()
        sums = files["SHA256SUMS.txt"]
        for invalid in (sums.split(b"\n", 1)[1], sums + sums, sums.replace(b"  ", b" ")):
            with self.subTest(invalid=invalid[:32]), self.assertRaises(Invalid):
                verify(pack({**files, "SHA256SUMS.txt": invalid}))
        with self.assertRaises(Invalid):
            verify(pack({**files, "index.html": b"modified"}))

    def test_unsafe_or_duplicate_paths_rejected_without_extraction(self):
        link = zipfile.ZipInfo("receipts/100.png")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        files = self.envelope()
        for extra in ("../originals/8.pdf", "/index.html", r"C:\a.pdf", "bad.html", "originals/8.pdf", link):
            with self.subTest(extra=extra), self.assertRaises(Invalid):
                verify(pack(files, extra))


if __name__ == "__main__":
    unittest.main()
