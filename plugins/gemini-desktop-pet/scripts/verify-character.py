"""Read-only asset QA; generated pixels/alpha are never changed here."""
from pathlib import Path
import json
from PIL import Image

root=Path(__file__).resolve().parents[1]
manifest=json.loads((root/'assets/character.json').read_text(encoding='utf-8'))
images=[Image.open(root/a['image']).convert('RGBA') for a in manifest['atlases']]
report={'apiVersion':manifest['apiVersion'],'atlasCount':len(images),'frames':[]}
for index,f in enumerate(manifest['frameSources']):
    x,y,w,h=f['rect'];im=images[f['atlas']].crop((x,y,x+w,y+h));alpha=im.getchannel('A')
    solid=alpha.point(lambda a:255 if a>32 else 0);bounds=solid.getbbox()
    border=max(solid.crop((0,0,w,1)).getextrema()[1],solid.crop((0,h-1,w,h)).getextrema()[1],solid.crop((0,0,1,h)).getextrema()[1],solid.crop((w-1,0,w,h)).getextrema()[1])
    report['frames'].append({'index':index,'atlas':f['atlas'],'bounds':bounds,'transparentPixels':alpha.histogram()[0],'opaquePixelBorder':border>0})
report['passed']=all(f['bounds'] and not f['opaquePixelBorder'] and f['transparentPixels']>0 for f in report['frames'])
print(json.dumps(report,indent=2))
if not report['passed']:raise SystemExit(1)
