"""Rasterises the chosen logo mark into public/*.png + public/favicon.svg.
Run: python3 scripts/make-icons.py [--logo classic|orbit|galaxy|yantra]   (default classic; needs Pillow)
Keep the LOGO constant in src/components/Logo.tsx in step. Geometry comes from scripts/logo_geom.py."""
import argparse, math, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from PIL import Image, ImageDraw, ImageFont
from logo_geom import MARKS, svg_shapes
ap = argparse.ArgumentParser(); ap.add_argument('--logo', choices=list(MARKS), default='classic'); LOGO = ap.parse_args().logo
S = 8; INK = (11, 11, 11)

def mark(size, tile=True, scale=1.0, full=False, ink=INK, bg=(255, 255, 255)):
    N = size * S; im = Image.new('RGBA', (N, N), (0, 0, 0, 0)); d = ImageDraw.Draw(im); u = N / 24
    if full: d.rectangle([0, 0, N, N], fill=bg)
    elif tile: d.rounded_rectangle([0, 0, N - 1, N - 1], radius=6.5 * u, fill=bg, outline=(0, 0, 0, 40), width=max(1, round(.5 * u)))
    k = lambda v: (12 + (v - 12) * scale) * u
    col = lambda a: tuple(round(c + (b - c) * (1 - a)) for c, b in zip(ink, bg)) + (255,)
    for s in MARKS[LOGO]:
        if s[0] == 'poly':
            p = [(k(x), k(y)) for x, y in s[1]]; w = s[2] * scale * u; c = (tuple(ink) if s[3] == 'currentColor' else tuple(int(s[3][i:i+2], 16) for i in (1, 3, 5))) + (255,)
            d.polygon(p, fill=c); d.line(p + [p[0], p[1]], fill=c, width=round(w), joint='curve')
            for x, y in p: d.ellipse([x - w / 2, y - w / 2, x + w / 2, y + w / 2], fill=c)
        elif s[0] == 'dot':
            _, cx, cy, r, a = s; cx, cy, r = k(cx), k(cy), r * scale * u
            d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=col(a))
        else:
            _, p, closed, w, a = s[:5]; lc = (tuple(int(s[5][i:i+2], 16) for i in (1, 3, 5)) + (255,)) if len(s) > 5 else col(a); p = [(k(x), k(y)) for x, y in p]; w = w * scale * u
            if closed: p = p + [p[0], p[1]]
            d.line(p, fill=lc, width=round(w), joint='curve')
            for x, y in ([] if closed else (p[0], p[-1])): d.ellipse([x - w / 2, y - w / 2, x + w / 2, y + w / 2], fill=lc)
    return im.resize((size, size), Image.LANCZOS)

for n, sz, kw in [('apple-touch-icon', 180, dict(full=True, scale=.92)), ('icon-192', 192, dict(scale=.9)), ('icon-512', 512, dict(scale=.9)), ('icon-maskable-512', 512, dict(full=True, scale=.7))]:
    mark(sz, **kw).save(f'public/{n}.png')

open('public/favicon.svg', 'w').write(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="32" height="32"><rect x=".5" y=".5" width="23" height="23" rx="6.5" fill="#ffffff" stroke="#000000" stroke-opacity=".16"/>'
    + svg_shapes(MARKS[LOGO], '#0b0b0b') + '</svg>\n')

# og / social preview (1200x630): mark, wordmark, one-line positioning. Font: DejaVu Sans (any TTF works).
W, H = 1200, 630; bg = Image.new('RGB', (W, H), (11, 11, 11)); d = ImageDraw.Draw(bg)
F = '/usr/share/fonts/truetype/dejavu/DejaVuSans'
big = ImageFont.truetype(F + '-Bold.ttf', 84); sm = ImageFont.truetype(F + '.ttf', 34)
bg.paste(mark(132), (110, 180), mark(132))
d.text((270, 196), 'CareerAgent', font=big, fill=(236, 236, 236))
d.text((110, 360), 'One application for everything.', font=ImageFont.truetype(F + '-Bold.ttf', 44), fill=(236, 236, 236))
d.text((110, 430), 'Find jobs, apply, track every application,', font=sm, fill=(143, 143, 143))
d.text((110, 478), 'tailor a resume per job and autofill forms.', font=sm, fill=(143, 143, 143))
bg.save('public/social-preview.png')
