"""Local receipt reader for a single, isolated worker process.

Image validation and PDF limits follow Nexus intelligence/documents.py. Keep
page coordinates for evidence, without exporting images, metadata or paths.
"""

from __future__ import annotations

from contextlib import closing, contextmanager
from functools import cache
from io import BytesIO
import json
import math
import os
from pathlib import Path
import sys
from typing import NamedTuple

from services.paddle_ocr.engine import MAX_BLOCKS, MAX_PAGE_CHARACTERS, PaddleEngine

MAX_DOCUMENT_BYTES = 20 * 1_048_576
MAX_PIXELS = 20_000_000
MAX_PAGES = 6
OCR_NAME = "PaddleOCR PP-OCRv6"
MODEL_NAMES = ("PP-OCRv6_small_det", "PP-OCRv6_small_rec")


class RecognitionError(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class _Piece(NamedTuple):
    text: str
    score: float
    left: float
    top: float
    right: float
    bottom: float

    @property
    def center(self):
        return (self.top + self.bottom) / 2

    @property
    def height(self):
        return self.bottom - self.top


def _span(pieces, width, height):
    bounds = (min(p.left for p in pieces), min(p.top for p in pieces),
              max(p.right for p in pieces), max(p.bottom for p in pieces))
    text = "".join(p.text for p in pieces)
    score = sum(p.score * len(p.text) for p in pieces) / len(text)
    return {"text": text, "confidence": round(score, 4),
            "box": [v / d for v, d in zip(bounds, (width, height) * 2)]}


def _lines(pieces: list[_Piece], width: float, height: float, *, native=False):
    # PDFium returns individual glyphs and Paddle returns word groups. Rebuild
    # visual rows before interpreting columns, regardless of PDF object order.
    rows = []
    for piece in sorted(pieces, key=lambda p: p.center):
        if not rows or piece.center - rows[-1][0].center > 0.48 * min(
            rows[-1][0].height, piece.height
        ):
            rows.append([])
        rows[-1].append(piece)

    if len(rows) > MAX_BLOCKS:
        raise RecognitionError("document_too_large")
    lines = []
    for row in rows:
        row.sort(key=lambda p: p.left)
        cuts = [0]
        for index, (prev, piece) in enumerate(zip(row, row[1:]), 1):
            gap = piece.left - prev.right
            if not native or gap > min(prev.height, piece.height) * 0.18:
                cuts.append(index)
        line = _span(row, width, height)
        if len(cuts) > 1:
            # Retain exact glyph / OCR group bounds for side-by-side invoice fields.
            cells = [_span(row[a:b], width, height) for a, b in zip(cuts, cuts[1:] + [len(row)])]
            line["text"] = " ".join(cell["text"] for cell in cells)
            if len(cells) <= 64:
                line["cells"] = cells
        lines.append(line)
    if sum(len(line["text"]) + 1 for line in lines) > MAX_PAGE_CHARACTERS + 1:
        raise RecognitionError("document_too_large")
    return lines


def model_cache() -> Path:
    # A verified local cache is required before importing PaddleX. Never let
    # its model resolver try a remote fallback when a directory is missing.
    configured = os.environ.get("CAMPUS_OCR_RUNTIME")
    root = Path(configured) if configured else Path(".local/ocr-runtime").absolute()
    if not root.is_absolute():
        raise RecognitionError("document_unavailable")
    for name in MODEL_NAMES:
        if not (root / "official_models" / name).is_dir():
            raise RecognitionError("document_unavailable")
    return root


@cache
def _engine():
    root = model_cache()
    # Paddle's Windows native filesystem layer can fail on an absolute path
    # containing Chinese characters. Preserve a relative path for local caches.
    if os.name == "nt" and root.is_relative_to(Path.cwd()):
        root = root.relative_to(Path.cwd())
    os.environ.update(
        PADDLE_PDX_CACHE_HOME=str(root),
        PADDLE_HOME=str(root),
        PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK="True",
        HF_HUB_OFFLINE="1",
        OMP_NUM_THREADS="2",
    )
    try:
        return PaddleEngine()
    except Exception:
        raise RecognitionError("document_unavailable") from None


def _ocr(image, number):
    engine = _engine()
    try:
        result = engine.recognize(image, number)
    except Exception:
        raise RecognitionError("recognition_failed") from None
    pieces = []
    for block in result["blocks"]:
        xs, ys = zip(*block["polygon"])
        pieces.append(
            _Piece(block["text"].strip(), block["score"], min(xs), min(ys), max(xs), max(ys))
        )
    return {"page": number, "method": "ocr", "lines": _lines(pieces, image.width, image.height)}


def _read_image(data):
    from PIL import Image, ImageOps

    try:
        with Image.open(BytesIO(data), formats=("PNG", "JPEG")) as image:
            if getattr(image, "n_frames", 1) != 1:
                raise RecognitionError("document_invalid")
            if image.width * image.height > MAX_PIXELS or max(image.size) > 20_000:
                raise RecognitionError("document_too_large")
            image.load()
            ImageOps.exif_transpose(image, in_place=True)
            if image.has_transparency_data:
                with image.convert("RGBA") as rgba:
                    pixels = Image.new("RGB", image.size, "white")
                    pixels.paste(rgba, mask=rgba.getchannel("A"))
            else:
                pixels = image.convert("RGB")
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise RecognitionError("document_too_large") from None
    with pixels:
        return _ocr(pixels, 1)


def _native_lines(page, textpage):
    import pypdfium2.raw as pdf

    count = textpage.count_chars()
    if count > MAX_PAGE_CHARACTERS:
        raise RecognitionError("document_too_large")
    # A scanned page can have a native page number or watermark. Do not
    # mistake that alone for a usable transcript of the page.
    width, height = page.get_size()
    pixels = 0
    image_area = 0
    for obj in page.get_objects(filter=[pdf.FPDF_PAGEOBJ_IMAGE]):
        pixels += math.prod(obj.get_px_size())
        if pixels > MAX_PIXELS:
            raise RecognitionError("document_too_large")
        left, bottom, right, top = obj.get_bounds()
        image_area += (right - left) * (top - bottom)
    if not count or page.get_rotation() or image_area > width * height * 0.5:
        return []
    x0, y0, x1, y1 = page.get_bbox()
    pieces = []
    for index in range(count):
        # Use character indices throughout. get_text_range() can add or drop
        # characters, leaving different indices for glyphs and their bounds.
        char = chr(pdf.FPDFText_GetUnicode(textpage, index))
        if char.isspace():
            continue
        if not char.isprintable() or char == "\ufffd":
            return []
        left, bottom, right, top = textpage.get_charbox(index, loose=True)
        if not all(math.isfinite(v) for v in (left, bottom, right, top)):
            return []
        # Some electronic invoices repeat footer text wholly outside the visible page.
        # Exclude only well-formed, disjoint glyphs. Never feed hidden text into evidence.
        if left < right and bottom < top and (right <= x0 or left >= x1 or top <= y0 or bottom >= y1):
            continue
        left, right = max(x0, left), min(x1, right)
        top, bottom = min(y1, top), max(y0, bottom)
        if right <= left or top <= bottom:
            return []
        pieces.append(_Piece(char, 1.0, left - x0, y1 - top, right - x0, y1 - bottom))
    return _lines(pieces, x1 - x0, y1 - y0, native=True)


def _read_pdf(data):
    import pypdfium2 as pdf

    pages = []
    with pdf.PdfDocument(data) as document:
        if not 1 <= len(document) <= MAX_PAGES:
            raise RecognitionError("document_page_limit")
        for index in range(len(document)):
            with closing(document[index]) as page:
                width, height = page.get_size()
                if not all(math.isfinite(v) and 0 < v <= 20_000 for v in (width, height)):
                    raise RecognitionError("document_too_large")
                with closing(page.get_textpage()) as textpage:
                    lines = _native_lines(page, textpage)
                if lines:
                    pages.append({"page": index + 1, "method": "text", "lines": lines})
                    continue
                scale = 200 / 72
                if math.ceil(width * scale) * math.ceil(height * scale) > MAX_PIXELS:
                    raise RecognitionError("document_too_large")
                with closing(page.render(scale=scale)) as bitmap, bitmap.to_pil() as pixels:
                    with pixels.convert("RGB") as rgb:
                        pages.append(_ocr(rgb, index + 1))
    return pages


@contextmanager
def _quiet_worker():
    # Redirect native library output as well as Python logs. This worker is
    # launched once per document and must never run inside a threaded server.
    with open(os.devnull, "wb") as sink:
        saved = [os.dup(1), os.dup(2)]
        try:
            os.dup2(sink.fileno(), 1)
            os.dup2(sink.fileno(), 2)
            yield
        finally:
            sys.stdout.flush()
            sys.stderr.flush()
            for fd, original in enumerate(saved, start=1):
                os.dup2(original, fd)
                os.close(original)


def recognize_bytes(data: bytes) -> dict:
    if not data:
        raise RecognitionError("document_invalid")
    if len(data) > MAX_DOCUMENT_BYTES:
        raise RecognitionError("document_too_large")
    try:
        with _quiet_worker():
            pages = _read_pdf(data) if data.startswith(b"%PDF-") else [_read_image(data)]
    except RecognitionError:
        raise
    except ImportError:
        raise RecognitionError("document_unavailable") from None
    except Exception:
        raise RecognitionError("document_invalid") from None
    methods = {p["method"] for p in pages}
    engines = [name for key, name in (("text", "PDFium"), ("ocr", OCR_NAME)) if key in methods]
    return {"engine": " + ".join(engines), "pages": pages}


def main() -> int:
    try:
        result = recognize_bytes(sys.stdin.buffer.read(MAX_DOCUMENT_BYTES + 1))
        for page in result["pages"]:
            for line in page["lines"]:
                line.pop("cells", None)  # internal layout only, preserve the CLI contract
    except RecognitionError as exc:
        result = {"code": exc.code}
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8"))
    return int("code" in result)


if __name__ == "__main__":
    raise SystemExit(main())
