"""Writes preview.html (open it, or render preview.png with Playwright). Run from the repo root."""
import sys; sys.path.insert(0, 'scripts')
from logo_geom import MARKS, svg_shapes
CLASSIC = '<rect x=".5" y=".5" width="23" height="23" rx="6.5" fill="#fff" stroke="rgba(0,0,0,.16)"/><g fill="none" stroke="#0b0b0b" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6.4 6.6 11.8 12l-5.4 5.4" stroke-opacity=".5"/><path d="M12.4 6.6 17.8 12l-5.4 5.4"/></g>'
names = [('door 1 cusp arch', svg_shapes(MARKS['door1'])), ('door 2 C-door', svg_shapes(MARKS['door2'])), ('door 3 arch+orbit', svg_shapes(MARKS['door3'])), ('bubble', svg_shapes(MARKS['bubble'])), ('classic (default)', CLASSIC), ('1 orbit', svg_shapes(MARKS['orbit'])), ('2 galaxy', svg_shapes(MARKS['galaxy'])), ('3 sri yantra', svg_shapes(MARKS['yantra']))]
def svg(inner, s): return f'<svg width="{s}" height="{s}" viewBox="0 0 24 24">{inner}</svg>'
def panel(theme):
    rows = ''
    for n, inner in names:
        rows += (f'<div class="row"><span class="n">{n}</span><span class="lg">{svg(inner,30)}<b>CareerAgent</b></span>'
                 + ''.join(f'<span class="sz">{svg(inner,s)}</span>' for s in (16, 32, 64)) + '</div>')
    return f'<section class="{theme}">{rows}</section>'
open('logo-options/preview.html', 'w').write('''<!doctype html><meta charset="utf-8"><title>Logo options</title><style>
body{margin:0;font:14px 'Google Sans Variable','Google Sans',system-ui,sans-serif;display:flex}
section{padding:24px 28px;width:560px}.light{background:#fff;color:#171717}.dark{background:#0b0b0b;color:#ececec}
.row{display:flex;align-items:center;gap:22px;height:74px;border-bottom:1px solid #8884}.n{width:110px;font-size:12px;opacity:.6}
.lg{display:inline-flex;align-items:center;gap:10px;width:190px}.lg b{font-size:20px;font-weight:600;letter-spacing:-.035em}svg{display:block;flex:none}
</style>''' + panel('light') + panel('dark'))
