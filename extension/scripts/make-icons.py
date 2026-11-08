"""Draws the CareerAgent mark (white tile, two chevrons) natively at each size so no icon is ever upscaled.
Run: python3 scripts/make-icons.py   (needs Pillow). Writes public/icon-*.png and store/brand/*.png."""
from PIL import Image, ImageDraw
S = 16
def mark(size, scale=1.0, tile=True):
    N = size * S; u = N / 24; im = Image.new('RGBA', (N, N), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    if tile: d.rounded_rectangle([0, 0, N - 1, N - 1], radius=6.5 * u, fill=(255, 255, 255, 255), outline=(0, 0, 0, 40), width=max(1, round(.5 * u)))
    k = lambda x, y: ((12 + (x - 12) * scale) * u, (12 + (y - 12) * scale) * u)
    w = round(2.7 * scale * u)
    for dx, col in ((0, (133, 133, 133, 255)), (6, (11, 11, 11, 255))):
        p = [k(6.4 + dx, 6.6), k(11.8 + dx, 12), k(6.4 + dx, 17.4)]
        d.line(p, fill=col, width=w, joint='curve')
        for x, y in (p[0], p[2]): d.ellipse([x - w / 2, y - w / 2, x + w / 2, y + w / 2], fill=col)
    return im.resize((size, size), Image.LANCZOS)
for n in (16, 24, 32, 48, 128): mark(n, 1.18 if n <= 32 else 1.0).save(f'public/icon-{n}.png')  # bolder glyph on the small toolbar sizes
import os; os.makedirs('store/brand', exist_ok=True)
mark(128).save('store/brand/webstore-icon-128.png'); mark(120).save('store/brand/google-oauth-logo-120.png'); mark(512).save('store/brand/logo-512.png')
