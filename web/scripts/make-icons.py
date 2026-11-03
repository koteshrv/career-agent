"""Rasterises the logo mark (Option B, see logo-options/) into public/*.png. Run: python3 scripts/make-icons.py (needs Pillow)."""
import math
from PIL import Image, ImageDraw
BRAND=(67,56,202); S=8
def mark(size, tile=True, scale=1.0, full=False):
    N=size*S; im=Image.new('RGBA',(N,N),(0,0,0,0)); d=ImageDraw.Draw(im); u=N/24
    if full: d.rectangle([0,0,N,N],fill=BRAND)
    elif tile: d.rounded_rectangle([0,0,N-1,N-1],radius=6.5*u,fill=BRAND)
    k=lambda v:(12+(v-12)*scale)*u
    def line(pts,w,a=255):
        pts=[(k(x),k(y)) for x,y in pts]; w=w*scale*u
        d.line(pts,fill=tuple(round(c+(255-c)*a/255) for c in BRAND)+(255,),width=round(w),joint='curve')
        for x,y in (pts[0],pts[-1]): d.ellipse([x-w/2,y-w/2,x+w/2,y+w/2],fill=tuple(round(c+(255-c)*a/255) for c in BRAND)+(255,))
    line([(6.4,6.6),(11.8,12),(6.4,17.4)],2.7,140)
    line([(12.4,6.6),(17.8,12),(12.4,17.4)],2.7)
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
