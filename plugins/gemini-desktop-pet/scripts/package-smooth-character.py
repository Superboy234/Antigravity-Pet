"""Publish a reviewable data-only character candidate, never install a plugin."""
import argparse, hashlib, json, shutil, zipfile
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image, ImageDraw

from character_review import write_review

ROOT=Path(__file__).resolve().parents[1]
ARTWORK=ROOT/'assets/gemini-v3-clean'

def write_json(file,value):
    file.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')

def write_stills(destination, manifest):
    size = 256
    background = (32, 32, 42)
    overview = Image.new('RGB', (size * 3, size * len(manifest['actions'])), background)
    draw = ImageDraw.Draw(overview)
    for row, (name, action) in enumerate(manifest['actions'].items()):
        frames = action['frames']
        for column, index in enumerate((frames[0], frames[len(frames) // 2], frames[-1])):
            source = manifest['frameSources'][index]
            x, y, width, height = source['rect']
            with Image.open(destination / manifest['atlases'][source['atlas']]['image']) as atlas:
                frame = atlas.crop((x, y, x + width, y + height))
            if name == 'wave' and column == 0:
                frame.save(destination / 'sample.png')
            thumb = frame.resize((size, size), Image.Resampling.LANCZOS)
            overview.paste(thumb, (column * size, row * size), thumb)
        draw.text((8, row * size + 8), name, fill='white')
    overview.save(destination / 'review-overview.jpg')

def main():
    parser=argparse.ArgumentParser();parser.add_argument('destination',type=Path);args=parser.parse_args()
    dest=args.destination.resolve()
    if dest.exists() or dest.with_suffix('.zip').exists():raise SystemExit('Destination already exists; historical candidates are immutable.')
    manifest=json.loads((ROOT/'assets/character.json').read_text(encoding='utf-8'))
    manifest.update(id='gemini-purple-smooth-v3-aligned-r3',name='Gemini · 紫星（定位修正版 r3）')
    dest.mkdir(parents=True);(dest/'assets').mkdir()
    for atlas in manifest['atlases']:
        source = ROOT / atlas['image']
        name = source.name
        shutil.copy2(source, dest / 'assets' / name)
        atlas['image'] = 'assets/' + name
    manifest['image']=manifest['atlases'][0]['image'];write_json(dest/'character.json',manifest)
    for source,target in [('quality-report.json','extraction-report.json'),('alpha-cleanup-report.json','alpha-cleanup-report.json')]:
        if (ARTWORK / source).is_file():
            shutil.copy2(ARTWORK / source, dest / target)
    write_review(dest,manifest)
    write_stills(dest, manifest)
    (dest/'README.md').write_text('''# 紫星 0.3 平滑插畫角色包（定位修正版）

11 個動作、132 格、11 張 2048×1536 透明圖集。保留平滑插畫線條與抗鋸齒。

解壓縮後，以瀏覽器開啟 `preview.html`。可切換深色／白色／棋盤背景、0.25×慢速、逐格、播放尺寸及重播；不需網路。預覽中的特殊動作會循環，方便檢查首尾；插件內仍為單次動作。

在 Gemini Pet 0.3 開發版的「設定 → 角色與動畫 → 匯入角色」選取 `character.json`，再選「Gemini · 紫星（定位修正版 r3）」。保留 `assets` 子目錄。修正版使用獨立 ID，可與先前匯入的角色並存。

圖集與內建角色共用。伸展、張望、揮手和拖曳沿用水平定位修正。r3 另外校正拖曳和慶祝的垂直位置，保留抬腳、跳躍、原始 RGBA 像素及播放時序。隨附的來源分格和 alpha 清理報告記錄定位前的加工。

來源為 imagegen 生成的紫色角色，沿用使用者提供的角色身份參考。固定鏡頭、錨點、透明邊緣與連續動作的製作方法參考 dsh-pet。此包最終檔案的 SHA-256 記於 `package-manifest.json`。

完整播放及 Windows 互動併入 v0.3 最終候選版驗收。角色包狀態為 `releaseEligible=false`。
''',encoding='utf-8')
    files=[dict(path=p.relative_to(dest).as_posix(),bytes=p.stat().st_size,sha256=hashlib.sha256(p.read_bytes()).hexdigest()) for p in sorted(dest.rglob('*')) if p.is_file()]
    write_json(dest/'package-manifest.json',dict(version='0.3.0',status='review-candidate',releaseEligible=False,createdAt=datetime.now(timezone.utc).isoformat(),style='smooth illustration; non-pixel',files=files))
    archive=dest.with_suffix('.zip')
    with zipfile.ZipFile(archive,'x',compression=zipfile.ZIP_DEFLATED,compresslevel=6) as z:
        for p in sorted(dest.rglob('*')):
            if p.is_file():z.write(p,Path(dest.name)/p.relative_to(dest))
    write_json(dest.with_suffix('.sha256.json'),dict(file=archive.name,bytes=archive.stat().st_size,sha256=hashlib.sha256(archive.read_bytes()).hexdigest(),releaseEligible=False))
    print(json.dumps(dict(directory=str(dest),zip=str(archive),files=len(files),frames=len(manifest['frameSources'])),ensure_ascii=False))

if __name__=='__main__':main()
