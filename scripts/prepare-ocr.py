"""Fetch only the two pinned PaddleOCR inference bundles (Python 3.11+)."""

import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import tarfile
from tempfile import TemporaryDirectory
import urllib.request


ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".local/ocr-models/official_models"
MANIFEST = ROOT / "services/paddle_ocr/model_manifest.json"
MODELS = ("PP-OCRv6_small_det", "PP-OCRv6_small_rec")
FILES = {"inference.json", "inference.yml", "inference.pdiparams"}
ORIGIN = "https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0"
MAX_BYTES = 64 * 1024 * 1024


def verify(directory, expected):
    total = 0
    for name, digest in expected.items():
        path = directory / name
        if path.is_symlink() or not path.is_file():
            raise SystemExit(f"Missing or linked file: {path}")
        with path.open("rb") as handle:
            if hashlib.file_digest(handle, "sha256").hexdigest() != digest:
                raise SystemExit(f"SHA-256 mismatch: {path}")
        total += path.stat().st_size
    return total


def download(model, directory, expected):
    url = f"{ORIGIN}/{model}_infer.tar"
    print(f"Downloading {url}", flush=True)
    with urllib.request.urlopen(url, timeout=45) as response:
        if not response.geturl().startswith(ORIGIN + "/"):
            raise SystemExit("Unexpected model source")
        data = response.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise SystemExit("Oversized model archive")

    # Never use archive paths as local paths. Commit the model only after all hashes match.
    with TemporaryDirectory(dir=CACHE) as temp:
        staging = Path(temp) / model
        staging.mkdir()
        size = 0
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as bundle:
            for member in bundle:
                name = PurePosixPath(member.name).name
                if not member.isfile() or name not in FILES:
                    continue
                size += member.size
                if size > MAX_BYTES or (staging / name).exists():
                    raise SystemExit("Unexpected model archive structure")
                with bundle.extractfile(member) as source:
                    (staging / name).write_bytes(source.read())
        verify(staging, expected)
        staging.rename(directory)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--verify", action="store_true", help="Offline check only")
    args = cli.parse_args()
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    if not CACHE.resolve().is_relative_to(ROOT) or set(manifest) != set(MODELS):
        raise SystemExit("Unexpected model cache or manifest")
    for model in MODELS:
        directory = CACHE / model
        expected = manifest[model]
        if set(expected) != FILES or directory.is_symlink() or not directory.resolve().is_relative_to(CACHE):
            raise SystemExit(f"Unexpected configuration for {model}")
        if not directory.exists() and not args.verify:
            CACHE.mkdir(parents=True, exist_ok=True)
            download(model, directory, expected)
        total = verify(directory, expected)
        print(f"OK {model}: 3 SHA-256 matches, {total:,} bytes")


if __name__ == "__main__":
    main()
