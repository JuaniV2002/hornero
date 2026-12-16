# Draws the app icon and writes public/icon-{180,192,512}.png, icon-maskable-512.png, favicon-96.png and badge-96.png:
#   uv run --with pillow --with numpy --with scipy python3 scripts/make-icons.py
# The oven is scripts/icon-oven.png. The header oven (public/oven-*) and og.jpg are separate drawings.
import pathlib
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy.spatial import cKDTree
from scipy.ndimage import gaussian_filter
HERE=pathlib.Path(__file__).parent; OUT=HERE.parent/'public'; N=1024
TOP,BOTTOM=(240,212,168),(224,188,138); THREAD=(255,250,236); GROOVE=(104,58,24); SHADOW=(84,46,18)
oven=Image.open(HERE/'icon-oven.png')
# leather grain: cells with soft creases, lit from the top left
r=np.random.default_rng(7); g=13; c=np.arange(-2,N//g+3)
P=(np.stack(np.meshgrid(c,c),-1).reshape(-1,2)+r.uniform(-.48,.48,(len(c)**2,2)))*g
yy,xx=np.mgrid[0:N,0:N].astype(float)
w=lambda s,k:gaussian_filter(r.standard_normal((N,N)),s)*s*k
d,_=cKDTree(P).query(np.stack([xx+w(9,9),yy+w(9,9)],-1).reshape(-1,2),k=2)
h=gaussian_filter(np.clip((d[:,1]-d[:,0]).reshape(N,N)/5,0,1),1.3)+w(2,.12)
gy,gx=np.gradient(h); lit=(gx+gy); lit/=lit.std(); tone=w(60,1); tone/=tone.std()
def leather(top,bot,grain=5):
    t=(yy/N)[...,None]; b=np.array(top)*(1-t)+np.array(bot)*t
    v=1-.16*np.clip(np.hypot(xx-N/2,yy-N*.42)/(N*.72),0,1)**2.2
    b=b*v[...,None]*(1+.012*tone[...,None])+lit[...,None]*grain+(h-h.mean())[...,None]*9
    return Image.fromarray(np.clip(b,0,255).astype(np.uint8)).convert('RGBA')
# the seam is a superellipse: n=2 is a circle, higher is squarer
def stitch(img,half,n,width,dashes):
    t=np.linspace(0,2*np.pi,20001); q=lambda f:np.sign(f)*np.abs(f)**(2/n)
    p=np.stack([q(np.cos(t)),q(np.sin(t))],1)*half*N+N/2
    s=np.r_[0,np.cumsum(np.hypot(*np.diff(p,axis=0).T))]; L=s[-1]/dashes; K=3
    at=lambda u:np.array([np.interp(u%s[-1],s,p[:,i]) for i in(0,1)])
    def layer(wd,frac,col,off=(0,0),blur=0):
        m=Image.new('L',(N*K,N*K)); D=ImageDraw.Draw(m)
        for i in range(dashes):
            for f in np.linspace(-frac/2,frac/2,60):
                e=(at((i+.5+f)*L)+off)*K; r=wd*K/2; D.ellipse([*(e-r),*(e+r)],fill=255)
        m=m.resize((N,N),Image.LANCZOS)
        if blur: m=m.filter(ImageFilter.GaussianBlur(blur))
        y=Image.new('RGBA',(N,N),col[:3]+(0,)); y.putalpha(m.point(lambda a:a*col[3]//255)); img.alpha_composite(y)
    layer(width*2.2,1,GROOVE+(110,),(0,0),5); layer(width*1.15,.6,GROOVE+(255,),(1,4),2)
    layer(width,.58,tuple(int(c*.86) for c in THREAD)+(255,)); layer(width*.72,.56,THREAD+(255,),(-1,-2),1.2)
def put(img,wide,cy):
    W=round(wide*N); o=oven.resize((W,round(W*oven.height/oven.width)),Image.LANCZOS); x=(N-W)//2; y=round(cy*N-o.height/2)
    for dx,dy,bl,op in[(0,26,30,.55),(0,8,8,.6)]:
        a=Image.new('L',(N,N)); a.paste(o.split()[3],(x+dx,y+dy)); a=a.filter(ImageFilter.GaussianBlur(bl)).point(lambda v:int(v*op))
        k=Image.new('RGBA',(N,N),SHADOW+(0,)); k.putalpha(a); img.alpha_composite(k)
    img.alpha_composite(o,(x,y))
def draw(half,n,width,dashes,wide,cy):
    i=leather(TOP,BOTTOM); stitch(i,half,n,width,dashes); put(i,wide,cy); return i
def save(i,name,size): i.resize((size,size),Image.LANCZOS).save(OUT/name,optimize=True)
app=draw(.447,5,19,56,.70,.505)
for size in (180,192,512): save(app.convert('RGB'),f'icon-{size}.png',size)
# Android crops this one to the phone's own shape. On round ones Chrome shows the central circle 87% wide; the seam's corners reach 83%.
save(draw(.345,4,17,42,.50,.497).convert('RGB'),'icon-maskable-512.png',512)
# browsers do not round the tab icon
m=Image.new('L',(N,N)); ImageDraw.Draw(m).rounded_rectangle((0,0,N-1,N-1),N*.22,fill=255); app.putalpha(m); save(app,'favicon-96.png',96)
# Android's status bar paints only the alpha of the badge: the oven as a flat shape, with its mouth cut out
b=Image.new('L',(N,N)); D=ImageDraw.Draw(b)
D.rectangle((440,90,584,330),fill=255); D.pieslice((92,190,932,1030),180,360,fill=255); D.rectangle((92,609,932,800),fill=255); D.rounded_rectangle((40,790,984,920),40,fill=255)
D.pieslice((332,450,692,810),180,360,fill=0); D.rectangle((332,629,692,790),fill=0)
m=Image.new('RGBA',(N,N),(255,255,255,0)); m.putalpha(b); save(m,'badge-96.png',96)
