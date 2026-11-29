"""Pack authored 4x3 sequences. One similarity transform per clip; no invented motion.

Source alpha is preserved. Bounds use alpha >=128 to exclude faint edge noise.
This prepares a review candidate, never changes the selected character manifest.
"""
from pathlib import Path
from PIL import Image, ImageDraw
import hashlib, json, argparse
from sprite_extract import split_sprites
from character_review import write_review

ROOT = Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser();parser.add_argument('--source-dir',type=Path,default=ROOT/'assets/gemini-v3-refined/source');parser.add_argument('--dest-dir',type=Path,default=ROOT/'assets/gemini-v3-refined');parser.add_argument('--extract-components',action='store_true');args=parser.parse_args()
DEST=args.dest_dir.resolve();SOURCE=args.source_dir.resolve();PREFIX=DEST.relative_to(ROOT).as_posix();DEST.mkdir(parents=True,exist_ok=True)
NAMES = ['idle','thinking','working','waiting','done','error','dragging','wave','celebrate','stretch','look']
manifest = dict(apiVersion=2,id='gemini-purple-refined',name='Gemini · 紫星 refined candidate',
    image=f'{PREFIX}/idle-atlas.png',atlases=[],frameSources=[],
    columns=4,rows=3,cellWidth=512,cellHeight=512,anchor=[.5,.9375],
    hitbox=[.05,.01,.9,.95],fallback='idle',actions={})
report = dict(status='review-candidate',releaseEligible=False,visualAccepted=False,clips={})
overview = Image.new('RGB',(768,256*len(NAMES)),(32,32,42))
html = ['<!doctype html><meta charset="utf-8"><title>Gemini authored animation review</title>',
    '<style>body{background:#20202a;color:#eee;font:16px sans-serif}main{display:flex;flex-wrap:wrap}article{margin:12px}canvas{width:256px;height:256px;background:repeating-conic-gradient(#30303b 0% 25%,#252530 0% 50%) 0/24px 24px}button{margin:8px}</style>',
    '<h1>11 authored sequences · review candidate</h1><p>Space: pause / resume. Each clip uses a single fixed transform. No rotation or synthetic movement.</p><main>']
for name in NAMES:
    path=SOURCE/f'{name}.png'
    source=Image.open(path).convert('RGBA')
    frames=[source.crop((round(c*source.width/4),round(r*source.height/3),round((c+1)*source.width/4),round((r+1)*source.height/3))) for r in range(3) for c in range(4)]
    extraction=None
    if args.extract_components:frames,extraction=split_sprites(source)
    bounds=[f.getchannel('A').point(lambda v:255 if v>=128 else 0).getbbox() for f in frames]
    if not all(bounds):raise ValueError(f'{name}: empty frame')
    # First and last standing poses define scale and placement for the ENTIRE clip.
    baseline=[bounds[0],bounds[-1]]
    height=sum(b[3]-b[1] for b in baseline)/2
    scale=430/height
    union=(min(b[0] for b in bounds),min(b[1] for b in bounds),max(b[2] for b in bounds),max(b[3] for b in bounds))
    scale=min(scale,460/(union[2]-union[0]),460/(union[3]-union[1]))
    center=sum((b[0]+b[2])/2 for b in baseline)/2
    bottom=sum(b[3] for b in baseline)/2
    tx=256-center*scale;ty=480-bottom*scale
    # Clamp whole-clip translation, preserving authored relative frame positions.
    tx=max(16-union[0]*scale,min(tx,496-union[2]*scale))
    ty=max(16-union[1]*scale,min(ty,496-union[3]*scale))
    packed=[]
    for frame in frames:
        canvas=Image.new('RGBA',(512,512))
        resized=frame.resize((round(frame.width*scale),round(frame.height*scale)),Image.Resampling.LANCZOS)
        canvas.alpha_composite(resized,(round(tx),round(ty)))
        packed.append(canvas)
    atlas=Image.new('RGBA',(2048,1536));index=len(manifest['atlases']);start=len(manifest['frameSources'])
    for i,f in enumerate(packed):
        x=i%4*512;y=i//4*512;atlas.alpha_composite(f,(x,y))
        manifest['frameSources'].append(dict(atlas=index,rect=[x,y,512,512]))
    atlas.save(DEST/f'{name}-atlas.png')
    manifest['atlases'].append(dict(image=f'{PREFIX}/{name}-atlas.png',width=2048,height=1536))
    durations=[300,160,140,120,120,120,120,120,140,160,200,400]
    manifest['actions'][name]=dict(frames=list(range(start,start+12)),fps=6,loop=name not in ['wave','celebrate','stretch','look'],frameDurationsMs=durations,durationMs=sum(durations))
    contact=Image.new('RGB',(1024,768),(32,32,42));draw=ImageDraw.Draw(contact)
    for i,f in enumerate(packed):
        thumb=f.resize((256,256));contact.paste(thumb,(i%4*256,i//4*256),thumb);draw.text((i%4*256+8,i//4*256+8),str(i+1),fill='white')
    contact.save(DEST/f'{name}-contact.jpg')
    previews=[]
    for f in packed:
        bg=Image.new('RGB',(256,256),(32,32,42));thumb=f.resize((256,256));bg.paste(thumb,(0,0),thumb);previews.append(bg)
    previews[0].save(DEST/f'{name}-preview.gif',save_all=True,append_images=previews[1:],duration=durations,loop=0)
    for col,i in enumerate([0,5,11]):overview.paste(previews[i],(col*256,NAMES.index(name)*256))
    ImageDraw.Draw(overview).text((8,NAMES.index(name)*256+8),name,fill='white')
    report['clips'][name]=dict(extraction=extraction,sourceSize=source.size,sourceSHA256=hashlib.sha256(path.read_bytes()).hexdigest(),sourceBounds=bounds,scale=scale,translation=[tx,ty],frames=12,baselineFootRange=[min(b[3] for b in bounds),max(b[3] for b in bounds)],visualReview='pending')
    html.append(f'<article><h2>{name}</h2><canvas width="512" height="512" data-src="{name}-atlas.png"></canvas></article>')
html.append('</main><script>let pause=false;onkeydown=e=>{if(e.code==="Space"){pause=!pause;e.preventDefault()}};const durations='+json.dumps(durations)+';for(const c of document.querySelectorAll("canvas")){const im=new Image();im.src=c.dataset.src;let t=0,last=performance.now();function draw(now){if(!pause)t+=now-last;last=now;let v=t%durations.reduce((a,b)=>a+b),i=0;while(v>=durations[i]&&i<11)v-=durations[i++];if(im.complete&&im.naturalWidth){const ctx=c.getContext("2d");ctx.clearRect(0,0,512,512);ctx.drawImage(im,i%4*512,Math.floor(i/4)*512,512,512,0,0,512,512)}requestAnimationFrame(draw)}requestAnimationFrame(draw)}</script>')
write_review(DEST,manifest)
(DEST/'character.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
(DEST/'quality-report.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
overview.save(DEST/'review-overview.jpg')
print(json.dumps(dict(clips=len(NAMES),frames=len(manifest['frameSources']),selectedManifestChanged=False)))
