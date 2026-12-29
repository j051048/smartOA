"""Bounded page reading and exact-scale, on-demand previews of the original bytes."""
from contextlib import closing
from io import BytesIO
import math

from .recognize import MAX_PIXELS, OCR_NAME, RecognitionError, _native_lines, _ocr, _read_image

MAX_PAGES = 30
MAX_CHARACTERS = 300_000


def _document(data):
    import pypdfium2 as pdf

    doc = pdf.PdfDocument(data)
    if not 1 <= len(doc) <= MAX_PAGES:
        doc.close()
        raise RecognitionError("document_page_limit")
    return doc


def _size(page):
    import pypdfium2.raw as pdf

    width, height = page.get_size()
    if not all(math.isfinite(v) and 0 < v <= 20_000 for v in (width, height)):
        raise RecognitionError("document_too_large")
    if sum(math.prod(img.get_px_size()) for img in page.get_objects(filter=[pdf.FPDF_PAGEOBJ_IMAGE])) > MAX_PIXELS:
        raise RecognitionError("document_too_large")
    return width, height


def _read_page(page, number):
    width, height = _size(page)
    with closing(page.get_textpage()) as text:
        lines = _native_lines(page, text)
    if lines and any(any(ch.isalpha() for ch in ln["text"]) for ln in lines):
        return {"page": number, "method": "text", "lines": lines}
    scale = 200 / 72
    if math.ceil(width * scale) * math.ceil(height * scale) > MAX_PIXELS:
        raise RecognitionError("document_too_large")
    with closing(page.render(scale=scale)) as bitmap, bitmap.to_pil() as image, image.convert("RGB") as rgb:
        return _ocr(rgb, number)


def read_pages(data: bytes):
    if data.startswith(b"%PDF-"):
        pages = []
        size = 0
        with _document(data) as doc:
            for index in range(len(doc)):
                with closing(doc[index]) as page:
                    result = _read_page(page, index + 1)
                size += sum(len(line["text"]) for line in result["lines"])
                if size > MAX_CHARACTERS:
                    raise RecognitionError("document_too_large")
                pages.append(result)
    else:
        pages = [_read_image(data)]
    if not any(p["lines"] for p in pages):
        raise RecognitionError("no_text")
    methods = {p["method"] for p in pages}
    engine = " + ".join(name for key, name in (("text", "PDFium"), ("ocr", OCR_NAME)) if key in methods)
    return engine, pages


def _encode(image):
    from PIL import Image

    with BytesIO() as stream:
        if image.has_transparency_data:
            with image.convert("RGBA") as rgba, Image.new("RGB", image.size, "white") as white:
                white.paste(rgba, mask=rgba.getchannel("A"))
                white.save(stream, "JPEG", quality=90)
        else:
            with image.convert("RGB") as rgb:
                rgb.save(stream, "JPEG", quality=90)
        return stream.getvalue()


def render_page(data: bytes, number: int) -> bytes:
    """Same PDFium view / EXIF orientation as recognition. Never paint originals."""
    if data.startswith(b"%PDF-"):
        with _document(data) as doc:
            if not 1 <= number <= len(doc):
                raise RecognitionError("document_invalid")
            with closing(doc[number - 1]) as page:
                width, height = _size(page)
                scale = min(2.6, 1850 / max(width, height))
                with closing(page.render(scale=scale)) as bitmap, bitmap.to_pil() as image:
                    return _encode(image)
    from PIL import Image, ImageOps

    with Image.open(BytesIO(data), formats=("PNG", "JPEG")) as image:
        if number != 1 or image.width * image.height > MAX_PIXELS or max(image.size) > 20_000:
            raise RecognitionError("document_invalid")
        ImageOps.exif_transpose(image, in_place=True)
        image.thumbnail((1850, 1850))
        return _encode(image)
