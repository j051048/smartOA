"""Generate the Web PWA PNG icons from the same vector shapes as public/emblem.svg.

Requires Pillow. Run from the repository root with:
    python scripts/generate-pwa-icons.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "apps" / "web" / "public" / "icons"
BACKGROUND = "#0f686a"
SCALE = 4


def draw_icon(size: int, *, full_bleed: bool, symbol_scale: float) -> Image.Image:
    pixels = size * SCALE
    image = Image.new("RGBA", (pixels, pixels), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    unit = pixels * symbol_scale / 48
    left = (pixels - 48 * unit) / 2
    top = (pixels - 48 * unit) / 2

    def xy(x: float, y: float) -> tuple[float, float]:
        return left + x * unit, top + y * unit

    if full_bleed:
        draw.rectangle((0, 0, pixels - 1, pixels - 1), fill=BACKGROUND)
    else:
        draw.rounded_rectangle((0, 0, pixels - 1, pixels - 1), radius=13 * unit, fill=BACKGROUND)

    # emblem.svg: white graduation cap, mint base, white tassel.
    draw.polygon([xy(5, 19), xy(24, 9), xy(43, 19), xy(24, 29)], fill="#ffffff")
    draw.polygon([xy(11, 25), xy(24, 32), xy(37, 25), xy(37, 33), xy(24, 40), xy(11, 33)], fill="#84ebd1")
    tassel_start, tassel_end = xy(41, 20), xy(41, 30)
    width = max(1, round(2 * unit))
    draw.line((tassel_start, tassel_end), fill="#ffffff", width=width)
    radius = width / 2
    for x, y in (tassel_start, tassel_end):
        draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill="#ffffff")

    return image.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    # "any" icons keep the rounded emblem; Apple and maskable icons use an opaque full-bleed tile.
    draw_icon(192, full_bleed=False, symbol_scale=1).save(OUT / "icon-192.png", optimize=True)
    draw_icon(512, full_bleed=False, symbol_scale=1).save(OUT / "icon-512.png", optimize=True)
    draw_icon(192, full_bleed=True, symbol_scale=0.78).save(OUT / "icon-maskable-192.png", optimize=True)
    draw_icon(512, full_bleed=True, symbol_scale=0.78).save(OUT / "icon-maskable-512.png", optimize=True)
    draw_icon(180, full_bleed=True, symbol_scale=0.82).save(OUT / "apple-touch-icon.png", optimize=True)


if __name__ == "__main__":
    main()
