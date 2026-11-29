#!/usr/bin/env python3
"""Pick the best fetched candidate per seeded company and apply the same defect filters.
usage: seed_logos_pick.py <seeded_dir> <pairs.json>...   (reads <seeded_dir>/raw/<slug>/meta.json, writes <seeded_dir>/<slug>.<ext> + seeded_report.json,
which scripts/filter_tier1_clean.py `sheets` can render with labelkey=companyKey)"""
import importlib.util, json, os, re, shutil, sys
from PIL import Image

spec = importlib.util.spec_from_file_location('flt', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'filter_tier1_clean.py'))
flt = importlib.util.module_from_spec(spec); spec.loader.exec_module(flt)
ORDER = {'apple': 0, 'apple-default': 0, 'manifest': 1, 'jsonld-logo': 2, 'img-logo': 3, 'icon': 4, 'mask': 5, 'og-logo': 6, 'google-s2': 7}
slug = lambda k: re.sub(r'[^a-z0-9]+', '_', k, flags=re.I).strip('_').lower()


def side(path, ext):
    return 10**6 if ext == 'svg' else min(Image.open(path).size)


def main(d, pair_files):
    pairs = [p for f in pair_files for p in json.load(open(f))]
    out = {'survivors': [], 'failed': []}
    for pr in pairs:
        rd = os.path.join(d, 'raw', slug(pr['key']))
        meta = json.load(open(os.path.join(rd, 'meta.json')))
        tried = []
        cands = sorted([c for c in meta['candidates'] if c['file']], key=lambda c: (0 if flt.sniff_ext(os.path.join(rd, c['file'])) == 'svg' and c['kind'] != 'google-s2' else ORDER.get(c['kind'], 9), -c['declaredPx']))
        chosen = None
        for c in cands:
            p = os.path.join(rd, c['file']); ext = flt.sniff_ext(p)
            if ext == 'bin': tried.append((c['kind'], 'unknown format')); continue
            try:
                if side(p, ext) < (96 if c['kind'] in ('apple', 'apple-default', 'icon', 'mask', 'manifest') else 64):
                    tried.append((c['kind'], f'small {Image.open(p).size if ext != "svg" else ""}')); continue
            except Exception as e:
                tried.append((c['kind'], f'corrupt {e}')); continue
            reason, detail = flt.svg_verdict(p) if ext == 'svg' else flt.raster_verdict(p, c['url'], '')
            if reason: tried.append((c['kind'], reason)); continue
            chosen = (c, ext); break
        if not chosen:
            out['failed'].append({'companyKey': pr['key'], 'domain': pr['domain'], 'title': meta['title'], 'tried': tried}); continue
        c, ext = chosen
        fn = f"{slug(pr['key'])}.{ext}"; shutil.copy2(os.path.join(rd, c['file']), os.path.join(d, fn))
        out['survivors'].append({'companyKey': pr['key'], 'file': fn, 'domain': pr['domain'], 'domainSource': pr.get('source', 'seed:manual'), 'kind': c['kind'], 'url': c['finalUrl'], 'contentType': {'png': 'image/png', 'jpg': 'image/jpeg', 'webp': 'image/webp', 'gif': 'image/gif', 'ico': 'image/x-icon', 'svg': 'image/svg+xml'}[ext], 'title': meta['title'], 'homeStatus': meta['home']['status'], 'tried': tried})
    json.dump(out, open(os.path.join(d, 'seeded_report.json'), 'w'), indent=1)
    for s in out['survivors']: print('OK  ', s['companyKey'], '|', s['kind'], '|', s['file'], '| home', s['homeStatus'], '|', s['title'][:50])
    for f in out['failed']: print('FAIL', f['companyKey'], '|', f['tried'])


if __name__ == '__main__': main(sys.argv[1], sys.argv[2:])
