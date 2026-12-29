"""Offline dependency and checksum probe. Never initialize models or read documents."""

from importlib.metadata import version
from importlib.util import find_spec
import sys

from services.paddle_ocr.engine import ENGINE_VERSION, verify_model_files
from services.risk.recognize import MODEL_NAMES, model_cache


def verify_runtime_versions() -> None:
    for package, expected in (
        ("paddleocr", ENGINE_VERSION),
        ("paddlex", "3.7.2"),
        ("paddlepaddle", "3.3.1"),
    ):
        if version(package) != expected:
            raise RuntimeError("PaddleOCR runtime version does not match pinned model")


def ready() -> bool:
    try:
        root = model_cache()
        verify_runtime_versions()
        if any(find_spec(name) is None for name in ("paddle", "paddlex", "paddleocr", "PIL", "pypdfium2")):
            return False
        for name in MODEL_NAMES:
            verify_model_files(name, root / "official_models" / name)
        return True
    except Exception:
        # A failed mount, missing package or bad digest must not leak paths to the health API.
        return False


if __name__ == "__main__":
    if not ready():
        raise SystemExit(1)
    sys.stdout.buffer.write(b"ok")
