"""Single source for the logo marks (24x24 viewBox). Run `python3 scripts/logo_geom.py` to regenerate
src/components/markShapes.ts and logo-options/{orbit,galaxy,sri-yantra}.svg. make-icons.py imports MARKS for the PNGs.
A shape is ('line', pts, closed, width, opacity) or ('dot', cx, cy, r, opacity). Colour is applied by the renderer (currentColor in the app)."""
import json, math, os
C = 12.0
def r2(v): return round(v, 2)
def pts(l): return [[r2(x), r2(y)] for x, y in l]

def orbit():
    a, b, rot, n = 10.6, 6.2, math.radians(-30), 96
    def at(t):
        x, y = a * math.cos(t), b * math.sin(t)
        return C + x * math.cos(rot) - y * math.sin(rot), C + x * math.sin(rot) + y * math.cos(rot)
    ring = [at(2 * math.pi * i / n) for i in range(n)]
    bx, by = at(math.radians(35))
    return [('line', pts(ring), True, 1.5, .5), ('dot', C, C, 3.0, 1), ('dot', r2(bx), r2(by), 1.9, 1)]

def galaxy():
    out = []
    for k in range(2):
        off = math.pi * k
        arm = []
        for i in range(25):
            th = 3.4 * i / 24                       # sweep of one arm
            r = 2.6 * math.exp(th * math.log(10.4 / 2.6) / 3.4)  # log spiral 2.6 -> 10.4
            arm.append((C + r * math.cos(th + off), C + r * math.sin(th + off)))
        out.append(('line', pts(arm), False, 1.8, 1))
        out.append(('dot', r2(C + 11.4 * math.cos(3.7 + off)), r2(C + 11.4 * math.sin(3.7 + off)), 0.9, .7))
    out.append(('dot', C, C, 1.9, 1))
    return out

def yantra():
    def tri(R, up, dy=0):
        return [(C + R * math.cos(math.radians(a)), C + dy + R * math.sin(math.radians(a))) for a in ((-90, 30, 150) if up else (90, 210, 330))]
    circle = [(C + 11 * math.cos(2 * math.pi * i / 72), C + 11 * math.sin(2 * math.pi * i / 72)) for i in range(72)]
    return [('line', pts(circle), True, 1.1, .6),
            ('line', pts(tri(8.8, True, 1.0)), True, 1.3, 1), ('line', pts(tri(7.2, False, -0.3)), True, 1.3, 1),
            ('line', pts(tri(4.6, True, 1.3)), True, 1.1, .7), ('line', pts(tri(3.4, False, -.3)), True, 1.0, .7),
            ('dot', C, C + 0.4, 0.9, 1)]

G = '#08bc86'
def bubble():
    k = 19.5 / 195
    X = lambda x: (x - 135) * k + 2.2
    Y = lambda y: (y - 417.5) * k + 12.4
    cx, cy, r = X(215), Y(421), 64 * k
    arc = [(cx + r * math.cos(math.radians(a)), cy + r * math.sin(math.radians(a))) for a in range(-6, 309, 5)]
    tail = [(X(247), Y(494)), (X(290), Y(503)), (X(268), Y(450))]
    check = [(X(187), Y(413)), (X(215), Y(441)), (X(321), Y(341))]
    return [('line', pts(arc), False, 28 * k, 1, G), ('poly', pts(tail), 14 * k, G), ('line', pts(check), False, 20 * k, 1)]

def bez(p0, p1, p2, p3, n=16):
    return [tuple((1-t)**3*a + 3*(1-t)**2*t*b + 3*(1-t)*t*t*c + t**3*d for a, b, c, d in zip(p0, p1, p2, p3)) for t in (i / n for i in range(n + 1))]

def door1():  # cusped (ogee) arch, door panel ajar in perspective, light as a forward chevron
    left = [(5, 22), (5, 11)] + bez((5, 11), (5, 7), (10.4, 6.6), (12, 2))[1:]
    right = [(24 - x, y) for x, y in reversed(left)]
    return [('line', pts(left + right), False, 1.6, 1),
            ('line', pts([(6.9, 10.8), (10.2, 12.6), (10.2, 19.6), (6.9, 21.2)]), True, 1.3, .6),
            ('line', pts([(14, 13.4), (16.8, 16.4), (14, 19.4)]), False, 1.7, 1)]

def door2():  # bold 'C' whose mouth is the doorway; the open panel sits in it. Solid, favicon-first.
    arc = [(12 + 7.2 * math.cos(math.radians(a)), 12 + 7.2 * math.sin(math.radians(a))) for a in range(46, 315, 6)]
    return [('line', pts(arc), False, 4.0, 1), ('poly', pts([(20.4, 9.0), (16.4, 10.7), (16.4, 15.3), (20.4, 17.4)]), 1.0, 'currentColor')]

def door3():  # round arch doorway, a small orbit and a dot walking in
    arch = [(5, 22), (5, 11)] + [(12 - 7 * math.cos(math.radians(a)), 11 - 7 * math.sin(math.radians(a))) for a in range(10, 180, 10)] + [(19, 11), (19, 22)]
    ring = [(12 + 3.7 * math.cos(2 * math.pi * i / 40), 15.2 + 3.7 * math.sin(2 * math.pi * i / 40)) for i in range(40)]
    return [('line', pts(arch), False, 1.6, 1), ('line', pts(ring), True, 1.1, .5), ('dot', 12, 15.2, 1.7, 1),
            ('dot', r2(12 + 3.7 * math.cos(math.radians(-50))), r2(15.2 + 3.7 * math.sin(math.radians(-50))), 1.0, 1)]

CLASSIC = [('line', [[6.4, 6.6], [11.8, 12], [6.4, 17.4]], False, 2.7, .5), ('line', [[12.4, 6.6], [17.8, 12], [12.4, 17.4]], False, 2.7, 1)]
MARKS = {'orbit': orbit(), 'galaxy': galaxy(), 'yantra': yantra(), 'bubble': bubble(), 'door1': door1(), 'door2': door2(), 'door3': door3(), 'classic': CLASSIC}

def svg_shapes(shapes, color='currentColor'):
    o = []
    for s in shapes:
        if s[0] == 'poly':
            c = color if s[3] == 'currentColor' else s[3]
            o.append(f'<path d="M' + ' '.join(f'{x} {y}' for x, y in s[1]) + f'Z" fill="{c}" stroke="{c}" stroke-width="{r2(s[2])}" stroke-linejoin="round"/>')
        elif s[0] == 'dot':
            o.append(f'<circle cx="{s[1]}" cy="{s[2]}" r="{s[3]}" fill="{color}"' + (f' fill-opacity="{s[4]}"' if s[4] < 1 else '') + '/>')
        else:
            d = 'M' + ' '.join(f'{x} {y}' for x, y in s[1]) + ('Z' if s[2] else '')
            o.append(f'<path d="{d}" fill="none" stroke="{s[5] if len(s) > 5 else color}" stroke-width="{r2(s[3])}" stroke-linecap="round" stroke-linejoin="round"' + (f' stroke-opacity="{s[4]}"' if s[4] < 1 else '') + '/>')
    return ''.join(o)

if __name__ == '__main__':
    root = os.path.join(os.path.dirname(__file__), '..')
    ts = '// Generated by scripts/logo_geom.py, do not edit. [kind, ...] shapes in a 24x24 box; see that file.\nexport type Shape = ["line", number[][], boolean, number, number, string?] | ["poly", number[][], number, string] | ["dot", number, number, number, number];\n'
    for k in ('orbit', 'galaxy', 'yantra', 'bubble', 'door1', 'door2', 'door3'):
        ts += f'export const {k.upper()}: Shape[] = {json.dumps(MARKS[k])};\n'
    open(os.path.join(root, 'src/components/markShapes.ts'), 'w').write(ts)
    for k, f in (('door1', 'door1'), ('door2', 'door2'), ('door3', 'door3'), ('bubble', 'bubble'), ('orbit', 'orbit'), ('galaxy', 'galaxy'), ('yantra', 'sri-yantra')):
        open(os.path.join(root, f'logo-options/{f}.svg'), 'w').write(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 190 32" width="190" height="32" color="#171717">'
            f'<g transform="translate(1 4) scale(1)">{svg_shapes(MARKS[k])}</g>'
            '<text x="34" y="22.5" font-family="\'Google Sans Variable\',\'Google Sans\',system-ui,sans-serif" font-size="20" font-weight="600" letter-spacing="-0.7" fill="currentColor">CareerAgent</text></svg>\n')
