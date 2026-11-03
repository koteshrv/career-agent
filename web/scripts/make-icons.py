"""Rasterises the logo mark (Option A, see logo-options/) into public/*.png. Run: python3 scripts/make-icons.py (needs Pillow)."""
import math
from PIL import Image, ImageDraw
BRAND=(67,56,202); S=8
def mark(size, tile=True, scale=1.0, full=False):
    N=size*S; im=Image.new('RGBA',(N,N),(0,0,0,0)); d=ImageDraw.Draw(im); u=N/24
    if full: d.rectangle([0,0,N,N],fill=BRAND)
    elif tile: d.rounded_rectangle([0,0,N-1,N-1],radius=6.5*u,fill=BRAND)
    k=lambda v:(12+(v-12)*scale)*u
    def line(pts,w):
        pts=[(k(x),k(y)) for x,y in pts]; w=w*scale*u
        d.line(pts,fill='white',width=round(w),joint='curve')
        for x,y in (pts[0],pts[-1]): d.ellipse([x-w/2,y-w/2,x+w/2,y+w/2],fill='white')
    cx,cy,r=11.2,12,6.6
    w=2.8*scale*u; R=r*scale*u; X,Y=k(cx),k(cy)
    d.arc([X-R-w/2,Y-R-w/2,X+R+w/2,Y+R+w/2],42,318,fill='white',width=round(w))
    for a in (42,318):
        ex,ey=X+R*math.cos(math.radians(a)),Y+R*math.sin(math.radians(a)); d.ellipse([ex-w/2,ey-w/2,ex+w/2,ey+w/2],fill='white')
    line([(12.4,9.6),(15.2,12),(12.4,14.4)],2.4)
    return im.resize((size,size),Image.LANCZOS)
for n,sz,kw in [('apple-touch-icon',180,dict(full=True,scale=.92)),('icon-192',192,{}),('icon-512',512,{}),('icon-maskable-512',512,dict(full=True,scale=.7))]:
    mark(sz,**kw).save(f'public/{n}.png')

# og / social preview (1200x630): mark, wordmark, one-line positioning. Font: DejaVu Sans (any TTF works).
from PIL import ImageFont
W,H=1200,630; bg=Image.new('RGB',(W,H),(11,11,11)); d=ImageDraw.Draw(bg)
F='/usr/share/fonts/truetype/dejavu/DejaVuSans'
big=ImageFont.truetype(F+'-Bold.ttf',84); sm=ImageFont.truetype(F+'.ttf',34)
bg.paste(mark(132),(110,180),mark(132))
d.text((270,196),'Career',font=big,fill=(236,236,236)); x=270+d.textlength('Career',font=big)
d.text((x,196),'Agent',font=big,fill=(180,182,255))
d.text((110,360),'One application for everything.',font=ImageFont.truetype(F+'-Bold.ttf',44),fill=(236,236,236))
d.text((110,430),'Find jobs, apply, track every application,',font=sm,fill=(143,143,143))
d.text((110,478),'tailor a resume per job and autofill forms.',font=sm,fill=(143,143,143))
bg.save('public/social-preview.png')
