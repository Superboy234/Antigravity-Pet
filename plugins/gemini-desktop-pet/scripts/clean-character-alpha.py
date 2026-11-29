"""User-authorized conservative alpha cleanup, preserving non-pixel artwork.

Generated sheets contain saturated blue/magenta pixels with alpha 1..8.
Discard only this <3.2% opacity floor; do not erode, quantize, redraw, move,
resize, recolor, or change any pixel whose alpha is greater than 8.
Original sheets are immutable. Pack/render later with smooth Lanczos filtering.
"""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parents[1]
SOURCE=ROOT/'assets/gemini-v3-refined/source'
DEST=ROOT/'assets/gemini-v3-clean'
NAMES=['idle','thinking','working','waiting','done','error','dragging','wave','celebrate','stretch','look']
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def clean(name):
    source=SOURCE/f'{name}.png';image=Image.open(source).convert('RGBA');original=np.array(image);result=original.copy();discard=original[:,:,3]<=8;result[discard]=0
    assert np.array_equal(result[~discard],original[~discard])
    assert image.size==(result.shape[1],result.shape[0])
    target=DEST/'source'/source.name;target.parent.mkdir(parents=True,exist_ok=True)
    Image.fromarray(result).save(target,icc_profile=image.info.get('icc_profile'))
    alpha=original[:,:,3];row={'sourceSHA256':sha(source),'outputSHA256':sha(target),'size':image.size,'alphaCutoff':8,'removedFaintPixels':int(((alpha>0)&discard).sum()),'remainingVisiblePixels':int((~discard).sum()),'foregroundRGBAUnchanged':True,'resampling':'none','style':'high-resolution smooth anime illustration; not pixel art'}
    # Native first-cell comparison on black, white and checker backgrounds.
    rect=(0,0,round(image.width/4),round(image.height/3));before=image.crop(rect);after=Image.fromarray(result).crop(rect);w,h=before.size
    contact=Image.new('RGB',(w*6,h+30),(35,35,40));draw=ImageDraw.Draw(contact)
    for column,(sprite,kind,title) in enumerate([(before,'black','before / black'),(after,'black','clean / black'),(before,'white','before / white'),(after,'white','clean / white'),(before,'checker','before / checker'),(after,'checker','clean / checker')]):
        bg=Image.new('RGBA',(w,h),'black' if kind=='black' else 'white');bgdraw=ImageDraw.Draw(bg)
        if kind=='checker':
            for y in range(0,h,16):
                for x in range(0,w,16):bgdraw.rectangle((x,y,x+15,y+15),fill=(100,100,110,255) if (x//16+y//16)%2 else (165,165,175,255))
        bg.alpha_composite(sprite);contact.paste(bg.convert('RGB'),(column*w,30));draw.text((column*w+5,8),title,fill='white')
    contact.save(DEST/f'{name}-alpha-comparison.png');after.save(DEST/f'{name}-first-frame.png')
    return row
def main():
    parser=argparse.ArgumentParser();parser.add_argument('--clips',nargs='+',choices=NAMES,default=['wave']);args=parser.parse_args();DEST.mkdir(parents=True,exist_ok=True)
    file=DEST/'alpha-cleanup-report.json';report=json.loads(file.read_text(encoding='utf-8')) if file.exists() else {'authorization':'User chose programmatic alpha cleanup and explicitly requested non-pixel style on 2026-11-07.','method':'Only alpha <=8 becomes RGBA zero; every other RGBA value is bit-identical.','sourcePreserved':True,'releaseEligible':False,'clips':{}}
    for name in args.clips:report['clips'][name]=clean(name)
    file.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'cleanedClips':args.clips,'allForegroundRGBAUnchanged':all(row['foregroundRGBAUnchanged'] for row in report['clips'].values()),'releaseEligible':False}))
if __name__=='__main__':main()
