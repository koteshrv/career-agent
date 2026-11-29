#!/usr/bin/env python3
"""Offline defect filter + contact sheets for saved logos (PIL only, no numpy).

  filter_tier1_clean.py filter  <src_dir> <clean_dir> <rejected_dir> <chunks_glob>
  filter_tier1_clean.py sheets  <dir> <title>      # white + dark (#0b0b0b) 48-per-sheet sheets + index.html

Rules (first hit wins; reason goes into the rejected file name):
  CORRUPT, PHOTO_URL (avatar/headshot/recruiter/profile tokens), TINY_CREST_UNDER_64 (short side < 64),
  MOSTLY_EMPTY (<4% content), WHITE_ON_TRANSPARENT (almost no pixel visible against white),
  PHOTO (skin-tone dominant / no dominant flat colour = continuous tone), JPEG_SOURCE_UNCERTAIN is NOT a rule.
Sheets are HTML screenshotted with headless Chrome so SVGs render natively.
"""
import glob, json, os, re, shutil, subprocess, sys
from PIL import Image

PHOTO_TOKENS = re.compile(r'(?:^|[-_./?=&])(avatars?|headshots?|recruiters?|profile|team|square_226|portrait|people)(?:$|[-_./?=&])', re.I)
# judged by eye on the survivor sheets: key -> rejection reason
MANUAL = {k: 'BANNER' for k in ('24hours group', 'amrest', 'eram talent', 'lv petroleum', 'circlek')}
MANUAL.update({k: 'WRONG_COMPANY' for k in ('tiffany', 'tcgplayer (apply)', 'sumitomo electric group', 'healthcare', 'hcmportal', 'ace')})
MANUAL.update({'2coms': 'ILLUSTRATION', 'monro': 'WEAK_ON_WHITE', 'jeffersonhealth': 'WEAK_ON_WHITE'})


def lum(r, g, b):
    return 0.299 * r + 0.587 * g + 0.114 * b


def svg_verdict(path):
    s = open(path, 'rb').read().decode('utf-8', 'ignore')
    if len(s.strip()) < 50:
        return 'MOSTLY_EMPTY', 'empty svg'
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        h = os.path.join(td, 'a.html'); o = os.path.join(td, 'a.png')
        import base64
        b64 = base64.b64encode(s.encode()).decode()
        open(h, 'w').write(f'<style>body{{margin:0}}</style><img src="data:image/svg+xml;base64,{b64}" style="width:256px;height:256px;object-fit:contain">')
        subprocess.run(['google-chrome', '--headless=new', '--no-sandbox', '--disable-gpu', '--default-background-color=00000000', '--virtual-time-budget=3000', '--window-size=256,256', f'--screenshot={o}', 'file://' + h], capture_output=True)
        if not os.path.exists(o): return 'CORRUPT', 'svg render failed'
        r = raster_verdict(o, '', '')
        return (None, 'svg') if r[0] in (None, 'TINY_CREST_UNDER_64') else r


def raster_verdict(path, url, src):
    try:
        im = Image.open(path); im.load()
    except Exception as e:
        return 'CORRUPT', str(e)
    w, h = im.size
    if min(w, h) < 64:
        return 'TINY_CREST_UNDER_64', f'{w}x{h}'
    if PHOTO_TOKENS.search(url or '') or PHOTO_TOKENS.search(os.path.basename(path)):
        return 'PHOTO_URL', url
    t = im.convert('RGBA'); t.thumbnail((96, 96)); px = list(t.getdata()); n = len(px)
    op = [p for p in px if p[3] >= 16]
    transp = 1 - len(op) / n
    if not op:
        return 'MOSTLY_EMPTY', 'fully transparent'
    if transp > 0.05:  # real transparency: judge opaque pixels against a white card
        if len(op) / n < 0.04:
            return 'MOSTLY_EMPTY', f'{len(op)*100/n:.1f}% visible'
        solid = [(i % t.width, i // t.width, p) for i, p in enumerate(px) if p[3] >= 128]
        ink = [(x, y) for x, y, p in solid if lum(*p[:3]) < 200]
        white = sum(1 for _, _, p in solid if min(p[:3]) >= 225)
        if not ink or len(ink) / len(solid) < 0.15 or len(ink) / n < 0.012:
            return 'WHITE_ON_TRANSPARENT', f'ink {len(ink)*100/max(1,len(solid)):.1f}% of opaque'
        backed = len(solid) / n >= 0.6  # mostly opaque canvas = white padding, not white ink
        if not backed and white / len(solid) >= 0.45:  # white-heavy: ok only if the ink spans the whole mark (white holes), not a small coloured glyph
            sx = [x for x, _, _ in solid]; sy = [y for _, y, _ in solid]; ix = [x for x, _ in ink]; iy = [y for _, y in ink]
            if (max(ix) - min(ix) + 1) * (max(iy) - min(iy) + 1) < 0.5 * (max(sx) - min(sx) + 1) * (max(sy) - min(sy) + 1):
                return 'WHITE_ON_TRANSPARENT', f'white text, small coloured glyph ({white*100/len(solid):.0f}% white)'
        return None, f'transp={transp:.2f}'
    rgb = [p[:3] for p in px]
    bg = max(set((r >> 4, g >> 4, b >> 4) for r, g, b in rgb), key=lambda k: sum(1 for r, g, b in rgb if (r >> 4, g >> 4, b >> 4) == k))
    cx = [p for p in rgb if abs((p[0] >> 4) - bg[0]) + abs((p[1] >> 4) - bg[1]) + abs((p[2] >> 4) - bg[2]) > 2]
    if len(cx) / n < 0.04:
        return 'MOSTLY_EMPTY', f'{len(cx)*100/n:.1f}% content'
    # photo cues: bins at 5 bits/channel, share of most common bin, skin tone share
    from collections import Counter
    bins = Counter((r >> 3, g >> 3, b >> 3) for r, g, b in rgb)
    top = bins.most_common(1)[0][1] / n
    skin = sum(1 for r, g, b in rgb if r > 95 and r > g > b and 0.55 * r < g < 0.9 * r and b > 0.35 * r and r - b > 25) / n
    if skin > 0.2 and len(bins) > 300:
        return 'PHOTO', f'skin {skin:.2f} bins {len(bins)}'
    if top < 0.1 and len(bins) > 900 and src in ('ogimage', 'headerimg'):
        return 'PHOTO', f'continuous tone: top {top:.2f} bins {len(bins)}'
    return None, f'top={top:.2f} bins={len(bins)} skin={skin:.2f}'


def sniff_ext(p):
    b = open(p, 'rb').read(12)
    if b[:4] == b'\x89PNG': return 'png'
    if b[:2] == b'\xff\xd8': return 'jpg'
    if b[8:12] == b'WEBP': return 'webp'
    if b[:3] == b'GIF': return 'gif'
    if b[:4] == b'\0\0\1\0': return 'ico'
    return 'svg' if b'<svg' in open(p, 'rb').read(4096).lower() else 'bin'


def do_filter(src, clean, rej, chunks_glob):
    for d in (clean, rej):
        shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
    items = []
    for f in glob.glob(chunks_glob):
        items += [i for i in json.load(open(f)) if i.get('status') == 'SUCCESS' and i.get('localPath')]
    out = {'survivors': [], 'rejected': []}
    for it in sorted(items, key=lambda i: i['companyKey']):
        p = os.path.join(src, os.path.basename(it['localPath']))
        if not os.path.exists(p):
            out['rejected'].append({**it, 'reason': 'CORRUPT', 'detail': 'missing'}); continue
        ext = sniff_ext(p)
        if it['companyKey'] in MANUAL:
            reason, detail = MANUAL[it['companyKey']], 'manual, by eye'
        elif '(portfolio' in it['companyKey']:  # VC job boards carry the portfolio company's logo, not the VC's
            reason, detail = 'WRONG_COMPANY', 'portfolio board logo'
        else:
            reason, detail = svg_verdict(p) if ext == 'svg' else raster_verdict(p, it.get('logoUrl', ''), it.get('logoSource', ''))
        base = os.path.splitext(os.path.basename(p))[0]
        if reason:
            shutil.copy2(p, os.path.join(rej, f'{base}__{reason}.{ext}'))
            out['rejected'].append({'companyKey': it['companyKey'], 'reason': reason, 'detail': detail, 'file': f'{base}__{reason}.{ext}'})
        else:
            fn = f'{base}.{ext}'; shutil.copy2(p, os.path.join(clean, fn))
            out['survivors'].append({'companyKey': it['companyKey'], 'file': fn, 'contentType': {'png': 'image/png', 'jpg': 'image/jpeg', 'webp': 'image/webp', 'gif': 'image/gif', 'ico': 'image/x-icon', 'svg': 'image/svg+xml'}[ext], 'detail': detail, 'logoUrl': it.get('logoUrl'), 'source': it.get('logoSource'), 'ats': it.get('atsProvider'), 'jobCount': it.get('jobCount')})
    by = {}
    for r in out['rejected']: by[r['reason']] = by.get(r['reason'], 0) + 1
    out['rejectedByReason'] = by
    json.dump(out, open(os.path.join(clean, 'clean_report.json'), 'w'), indent=1)
    print(f"survivors={len(out['survivors'])} rejected={len(out['rejected'])} {by}")


def do_sheets(d, title, report='clean_report.json', labelkey='companyKey'):
    rep = json.load(open(os.path.join(d, report)))
    items = rep['survivors']
    pages = [items[i:i + 48] for i in range(0, len(items), 48)]
    index = [f'<!doctype html><meta charset=utf-8><title>{title}</title><body style="font:14px sans-serif"><h1>{title}: {len(items)}</h1>']
    for mode, bg, fg in (('white', '#fff', '#555'), ('dark', '#0b0b0b', '#999')):
        for n, page in enumerate(pages, 1):
            tiles = ''.join(f'<div class=t><img src="{it["file"]}"><i>{it[labelkey][:22]}</i></div>' for it in page)
            html = f'<!doctype html><meta charset=utf-8><style>body{{margin:0;background:{bg}}}.g{{display:grid;grid-template-columns:repeat(8,150px);width:1200px}}.t{{width:150px;height:150px;box-sizing:border-box;border:1px solid {"#e5e5e5" if mode=="white" else "#222"};display:flex;flex-direction:column;align-items:center;justify-content:center}}img{{max-width:110px;max-height:100px;object-fit:contain}}i{{font:10px sans-serif;color:{fg};margin-top:6px}}</style><div class=g>{tiles}</div>'
            name = f'sheet-{mode}-{n:02d}'
            open(os.path.join(d, name + '.html'), 'w').write(html)
            rows = (len(page) + 7) // 8
            subprocess.run(['google-chrome', '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', f'--window-size=1200,{rows*150+10}', f'--screenshot={os.path.join(d, name + ".png")}', 'file://' + os.path.abspath(os.path.join(d, name + '.html'))], check=True, capture_output=True)
            index.append(f'<h3>{name}</h3><img src="{name}.png" style="max-width:100%;border:1px solid #ccc">')
    open(os.path.join(d, 'index.html'), 'w').write(''.join(index))
    print(f'{len(pages)} pages x2 in {d}')


if __name__ == '__main__':
    a = sys.argv
    if a[1] == 'filter': do_filter(*a[2:6])
    else: do_sheets(a[2], a[3], *(a[4:]))
