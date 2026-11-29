"""Portable offline review of authored frames; never modifies image pixels."""
import json
from pathlib import Path

def write_review(destination, manifest):
    # Review files sit next to the atlases, whereas the app manifest uses repo paths.
    data = dict(manifest)
    data['atlases'] = [dict(a, image=(a['image'] if (Path(destination)/a['image']).is_file() else Path(a['image']).name)) for a in manifest['atlases']]
    page = r'''<!doctype html><html lang="zh-Hant"><meta charset="utf-8">
<title>紫星角色逐格預覽</title><style>
body{margin:24px;background:#20202a;color:#eee;font:16px system-ui,sans-serif}
header{position:sticky;top:0;background:#20202af5;padding:12px;z-index:1;border:1px solid #686078;border-radius:12px}
button,select{font:inherit;padding:6px;margin:4px;background:#34303e;color:white;border:1px solid #82788e;border-radius:6px}
main{display:flex;flex-wrap:wrap}article{margin:12px}canvas{width:256px;height:256px;background:repeating-conic-gradient(#b0b0b8 0% 25%,#777780 0% 50%) 0/24px 24px}
body[data-bg="dark"] canvas{background:#101016}body[data-bg="light"] canvas{background:#fff}
p{max-width:70em}output{font-variant-numeric:tabular-nums}</style>
<header><b>紫星 · 平滑插畫（非像素）</b><br>
<button id="play">暫停</button><button id="prev">上一格</button><button id="next">下一格</button><button id="restart">從頭播放</button>
<label>速度 <select id="speed"><option value=".25">0.25×</option><option value=".5">0.5×</option><option value="1" selected>1×</option><option value="1.5">1.5×</option></select></label>
<label>背景 <select id="background"><option value="checker">棋盤</option><option value="dark">深色</option><option value="light">白色</option></select></label>
<label>尺寸 <select id="size"><option value="160">160 px</option><option value="256" selected>256 px</option><option value="512">512 px</option></select></label>
<p>Space 播放／暫停，←／→ 逐格。預覽依圖集播放並保留原始時序。預覽循環播放所有動作以檢查首尾，插件內的特殊動作只播放一次。美術驗收另記。</p></header><main></main>
<script>const manifest=__MANIFEST__;
let playing=true,speed=1,time=0,last=performance.now();const duration=Object.values(manifest.actions)[0].frameDurationsMs;
const total=duration.reduce((a,b)=>a+b,0),starts=duration.map((_,i)=>duration.slice(0,i).reduce((a,b)=>a+b,0));
function frameAt(t){let v=t%total,i=0;while(i<duration.length-1&&v>=duration[i])v-=duration[i++];return i}
const images=manifest.atlases.map(a=>{const im=new Image();im.src=a.image;return im});
const panels=Object.entries(manifest.actions).map(([name,action])=>{const article=document.createElement('article'),title=document.createElement('h2'),c=document.createElement('canvas'),status=document.createElement('output');title.textContent=name;c.width=c.height=512;article.append(title,c,document.createElement('br'),status);document.querySelector('main').append(article);return {action,c,status}});
const play=document.querySelector('#play');function setPlaying(v){playing=v;last=performance.now();play.textContent=v?'暫停':'播放'}
function step(delta){setPlaying(false);const i=(frameAt(time)+delta+duration.length)%duration.length;time=starts[i];draw()}
play.onclick=()=>setPlaying(!playing);document.querySelector('#prev').onclick=()=>step(-1);document.querySelector('#next').onclick=()=>step(1);
document.querySelector('#restart').onclick=()=>{time=0;setPlaying(true)};
document.querySelector('#speed').onchange=e=>{const now=performance.now();if(playing)time+=(now-last)*speed;last=now;speed=Number(e.target.value)};
document.querySelector('#background').onchange=e=>document.body.dataset.bg=e.target.value;
document.querySelector('#size').onchange=e=>panels.forEach(p=>{p.c.style.width=p.c.style.height=e.target.value+'px'});
onkeydown=e=>{if(['SELECT','BUTTON'].includes(e.target.tagName))return;if(e.code==='Space'){setPlaying(!playing);e.preventDefault()}if(e.code==='ArrowLeft'||e.code==='ArrowRight'){step(e.code==='ArrowLeft'?-1:1);e.preventDefault()}};
function draw(){const i=frameAt(time);for(const {action,c,status} of panels){const source=manifest.frameSources[action.frames[i]],im=images[source.atlas],ctx=c.getContext('2d');ctx.clearRect(0,0,512,512);ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';if(im.complete&&im.naturalWidth)ctx.drawImage(im,...source.rect,0,0,512,512);status.textContent=`影格 ${i+1}/12 · 完整循環 ${Math.floor(time/total)} · ${duration[i]} ms`}}
function tick(now){if(playing)time+=(now-last)*speed;last=now;draw();requestAnimationFrame(tick)}requestAnimationFrame(tick);
</script></html>'''
    (Path(destination)/'preview.html').write_text(page.replace('__MANIFEST__', json.dumps(data,ensure_ascii=False)),encoding='utf-8')

if __name__ == '__main__':
    import argparse
    parser=argparse.ArgumentParser();parser.add_argument('manifest',type=Path);args=parser.parse_args()
    write_review(args.manifest.parent,json.loads(args.manifest.read_text(encoding='utf-8')))
