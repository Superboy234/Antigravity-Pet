import React,{useCallback,useEffect,useRef,useState} from 'react';
import * as Switch from '@radix-ui/react-switch';
import * as Tabs from '@radix-ui/react-tabs';
import {PetView} from './pet-view';
import {Icon,type IconName} from './icons';
import {hotActionNotes,RangeSync} from './panel-logic';

const tabs:readonly (readonly [string,string,IconName])[]=[
 ['appearance','外觀與尺寸','spark'],
 ['interaction','互動與陪伴','murmur'],
 ['system','聊天與系統','settings'],
];
const run=(op:string,p?:any)=>window.pet.invoke(op,p);
const DEFAULT_SIZE=180;
const MIN_SIZE=100;
const MAX_SIZE=300;
const SIZE_STEP=18;
type GlassPresetId='classic'|'liquid'|'codex'|'frosted';
type ActiveGlassPreset=GlassPresetId|'custom';
const DEFAULT_GLASS_PRESET:GlassPresetId='classic';
const DEFAULT_GLASS_TRANSPARENCY=35;
const MIN_GLASS_TRANSPARENCY=15;
const MAX_GLASS_TRANSPARENCY=100;
const GLASS_THROTTLE_MS=80;
const GLASS_PRESET_ITEMS:readonly {id:GlassPresetId;label:string;transparency:number}[]=[
 {id:'classic',label:'經典（舊版）',transparency:35},
 {id:'liquid',label:'清透液態',transparency:72},
 {id:'codex',label:'極致通透',transparency:84},
 {id:'frosted',label:'高對比霧面',transparency:18},
];
const GLASS_PRESET_BY_ID:Record<GlassPresetId,{id:GlassPresetId;label:string;transparency:number}>={
 classic:GLASS_PRESET_ITEMS[0],
 liquid:GLASS_PRESET_ITEMS[1],
 codex:GLASS_PRESET_ITEMS[2],
 frosted:GLASS_PRESET_ITEMS[3],
};

const clampGlassTransparency=(value:number)=>
 Math.max(MIN_GLASS_TRANSPARENCY,Math.min(MAX_GLASS_TRANSPARENCY,Math.round(value)));
const presetForTransparency=(value:number):ActiveGlassPreset=>{
 const clamped=clampGlassTransparency(value);
 return GLASS_PRESET_ITEMS.find(item=>item.transparency===clamped)?.id??'custom';
};
const normalizeGlassPreset=(raw:unknown,transparency:number):ActiveGlassPreset=>{
 if(raw==='classic'||raw==='liquid'||raw==='codex'||raw==='frosted'||raw==='custom')return raw;
 return presetForTransparency(transparency);
};
const glassPresetOutputText=(preset:ActiveGlassPreset,transparency:number)=>{
 if(preset==='classic')return `${transparency}%（經典預設）`;
 if(preset==='custom')return `${transparency}%（自訂）`;
 return `${transparency}%（${GLASS_PRESET_BY_ID[preset].label}）`;
};
const applyLocalGlassTransparency=(value:number,preset?:ActiveGlassPreset)=>{
 const clamped=clampGlassTransparency(value);
 document.documentElement.style.setProperty('--glass-tint',((100-clamped)/100).toFixed(3));
 document.documentElement.dataset.glassTransparency=String(clamped);
 if(preset)document.documentElement.dataset.glassPreset=preset;
};
const sliderPercent=(value:number,min:number,max:number)=>{
 if(max<=min)return '0%';
 const pct=Math.max(0,Math.min(100,((value-min)/(max-min))*100));
 return `${pct.toFixed(1)}%`;
};
const glassEngineLabel=(engine:unknown)=>{
 if(engine==='dcomp')return 'DirectComposition 液態玻璃';
 if(engine==='acrylic')return 'Win11 DWM Acrylic';
 if(engine==='css')return 'CSS 降級模式';
 return document.documentElement.dataset.material==='dcomp'
  ?'DirectComposition 液態玻璃'
  :document.documentElement.dataset.material==='acrylic'
   ?'Win11 DWM Acrylic'
   :'CSS 降級模式';
};

interface HostStatusInfo {
 ok?:boolean;
 hostPid?:number;
 childPid?:number|null;
 running?:boolean;
 restarting?:boolean;
 bootId?:string;
 version?:string;
 buildHash?:string;
 sourceDir?:string;
 hasRollback?:boolean;
 pendingReceipts?:number;
 glassEngine?:string;
 error?:string;
}

interface UpdateCheckInfo {
 ok:boolean;
 sourceDir?:string;
 installedHash?:string;
 sourceHash?:string;
 changedFiles?:string[];
 hasChanges?:boolean;
 error?:string;
}

const labels:Record<string,string>={
 idle:'待命',thinking:'思考中',working:'工作中',waiting:'需要處理',
 done:'完成',error:'錯誤',unknown:'狀態待確認',dragging:'拖曳',
 wave:'揮手',celebrate:'慶祝',stretch:'伸懶腰',look:'張望',
};

function Toggle({checked,onChange,label,hint,disabled}:{
 checked:boolean;onChange:(v:boolean)=>void;label:string;hint?:string;disabled?:boolean;
}){
 return <label className="setting">
  <span>
   {label}
   {hint&&<small className="setting-hint">{hint}</small>}
  </span>
  <Switch.Root className="switch" checked={checked} onCheckedChange={onChange} aria-label={label} disabled={disabled}>
   <Switch.Thumb className="switch-thumb"/>
  </Switch.Root>
 </label>;
}

function RangeSetting({label,title,min,max,step,value,onCommit}:{
 label:(value:number)=>string;title?:string;min:number;max:number;step?:number;value:number;onCommit:(value:number)=>Promise<void>;
}){
 const [local,setLocal]=useState<number>();
 const commit=useRef(onCommit);
 commit.current=onCommit;
 const [sync]=useState(()=>new RangeSync(next=>commit.current(next),()=>setLocal(undefined)));
 useEffect(()=>{sync.echo();},[value]);
 useEffect(()=>()=>sync.dispose(),[]);
 const shown=local??value;
 return <label className="setting" title={title}>
  <span>{label(shown)}</span>
  <input type="range" className="codex-slider" min={min} max={max} step={step} value={shown}
   style={{'--slider-pct':sliderPercent(shown,min,max)} as React.CSSProperties}
   onPointerDown={()=>sync.grab()}
   onChange={e=>{const next=Number(e.target.value);setLocal(next);sync.change(next);}}
   onPointerUp={()=>sync.commit()} onPointerCancel={()=>sync.commit()} onKeyUp={()=>sync.commit()} onBlur={()=>sync.commit()}/>
 </label>;
}

export function SettingsView({data,onError}:{data:any;onError:(e:any)=>void}){
 const [status,setStatus]=useState('');
 const [previewAction,setPreviewAction]=useState('idle');
 const [previewEpoch,setPreviewEpoch]=useState(0);
 const [avatarFallback,setAvatarFallback]=useState(false);

 // Version & background hot-restart updater state
 const [hostStatus,setHostStatus]=useState<HostStatusInfo|null>(null);
 const [checkInfo,setCheckInfo]=useState<UpdateCheckInfo|null>(null);
 const [sourceDirInput,setSourceDirInput]=useState('');
 const [sourceDirDirty,setSourceDirDirty]=useState(false);
 const [updaterBusy,setUpdaterBusy]=useState<''|'status'|'check'|'restart'|'update'|'rollback'|'source'>('');
 const [updaterBanner,setUpdaterBanner]=useState<{kind:'ok'|'warn'|'err';title:string;detail?:string}|null>(null);
 const [pendingForce,setPendingForce]=useState<{action:'hot-restart'|'hot-update'|'rollback';pendingReceipts:number}|null>(null);

 const s=data.state.settings;
 const scalePercent=Math.round((s.size/DEFAULT_SIZE)*100);
 const compactBar=Boolean(s.mini);
 const serverTransparency=clampGlassTransparency(
  typeof data.glassTransparency==='number'&&Number.isFinite(data.glassTransparency)
   ?data.glassTransparency:DEFAULT_GLASS_TRANSPARENCY
 );
 const serverPreset=normalizeGlassPreset(data.glassPreset,serverTransparency);
 const [transparency,setTransparency]=useState<number>(serverTransparency);
 const [preset,setPreset]=useState<ActiveGlassPreset>(serverPreset);
 const draggingGlass=useRef(false);
 const lastSentGlass=useRef(serverTransparency);
 const pendingGlass=useRef<number|undefined>(undefined);
 const lastCommitAt=useRef(0);
 const throttleTimer=useRef<number|undefined>(undefined);

 const configure=async(p:any)=>{
  try{await run('configure',p);setStatus('已儲存');}
  catch(e){setStatus('儲存失敗');onError(e);}
 };
 const stepSize=(delta:number)=>{
  const next=Math.max(MIN_SIZE,Math.min(MAX_SIZE,Math.round(s.size+delta)));
  if(next!==s.size)void configure({size:next});
 };

 const sendGlassTransparency=(value:number)=>{
  const clamped=clampGlassTransparency(value);
  pendingGlass.current=undefined;
  if(clamped===lastSentGlass.current)return;
  lastSentGlass.current=clamped;
  lastCommitAt.current=Date.now();
  void configure({glassTransparency:clamped});
 };
 const scheduleGlassTransparency=(value:number)=>{
  const clamped=clampGlassTransparency(value);
  pendingGlass.current=clamped;
  const elapsed=Date.now()-lastCommitAt.current;
  if(elapsed>=GLASS_THROTTLE_MS&&throttleTimer.current===undefined){
   sendGlassTransparency(clamped);
   return;
  }
  if(throttleTimer.current===undefined){
   throttleTimer.current=window.setTimeout(()=>{
    throttleTimer.current=undefined;
    if(pendingGlass.current!==undefined)sendGlassTransparency(pendingGlass.current);
   },Math.max(16,GLASS_THROTTLE_MS-elapsed));
  }
 };
 const handleTransparencyChange=(e:React.ChangeEvent<HTMLInputElement>)=>{
  const next=clampGlassTransparency(Number(e.target.value));
  const nextPreset=presetForTransparency(next);
  setTransparency(next);
  setPreset(nextPreset);
  applyLocalGlassTransparency(next,nextPreset);
  scheduleGlassTransparency(next);
 };
 const commitTransparencyNow=()=>{
  draggingGlass.current=false;
  if(throttleTimer.current!==undefined){
   clearTimeout(throttleTimer.current);
   throttleTimer.current=undefined;
  }
  if(pendingGlass.current!==undefined)sendGlassTransparency(pendingGlass.current);
 };
 const selectGlassPreset=(id:GlassPresetId)=>{
  const item=GLASS_PRESET_BY_ID[id];
  draggingGlass.current=false;
  if(throttleTimer.current!==undefined){
   clearTimeout(throttleTimer.current);
   throttleTimer.current=undefined;
  }
  pendingGlass.current=undefined;
  setPreset(id);
  setTransparency(item.transparency);
  lastSentGlass.current=item.transparency;
  lastCommitAt.current=Date.now();
  applyLocalGlassTransparency(item.transparency,id);
  void configure({glassPreset:id});
 };
 const resetGlassTransparency=()=>{
  selectGlassPreset(DEFAULT_GLASS_PRESET);
 };

 const refreshHostStatus=useCallback(async(silent=true)=>{
  if(!silent)setUpdaterBusy('status');
  try{
   const res=await run('host-status');
   if(res&&typeof res==='object'){
    setHostStatus(res);
    if(typeof res.sourceDir==='string'&&!sourceDirDirty){
     setSourceDirInput(res.sourceDir);
    }
   }
  }catch{
   // Standalone non-host mode may not expose host-status; keep snapshot metadata cleanly.
  }finally{
   if(!silent)setUpdaterBusy('');
  }
 },[sourceDirDirty]);

 useEffect(()=>{
  void refreshHostStatus(true);
 },[refreshHostStatus]);

 const handleSaveSourceDir=async()=>{
  if(updaterBusy)return;
  const trimmed=sourceDirInput.trim();
  setUpdaterBusy('source');
  setUpdaterBanner(null);
  try{
   const res=await run('set-source-dir',{sourceDir:trimmed});
   if(res?.ok===false){
    setUpdaterBanner({kind:'err',title:'無法更新來源目錄',detail:res.error||'請檢查路徑是否有效'});
   }else{
    setSourceDirDirty(false);
    setSourceDirInput(typeof res?.sourceDir==='string'?res.sourceDir:trimmed);
    setUpdaterBanner({kind:'ok',title:'來源更新目錄已儲存'});
    await refreshHostStatus(true);
   }
  }catch(err:any){
   setUpdaterBanner({kind:'err',title:'無法更新來源目錄',detail:err?.message||'操作失敗'});
  }finally{
   setUpdaterBusy('');
  }
 };

 const handleCheckUpdate=async()=>{
  if(updaterBusy)return;
  setUpdaterBusy('check');
  setUpdaterBanner(null);
  setPendingForce(null);
  try{
   const payload=sourceDirInput.trim()?{sourceDir:sourceDirInput.trim()}:undefined;
   const res=await run('check-update',payload) as UpdateCheckInfo|undefined;
   if(res&&typeof res==='object'){
    setCheckInfo(res);
    if(res.ok){
     const count=Array.isArray(res.changedFiles)?res.changedFiles.length:0;
     setUpdaterBanner({
      kind:'ok',
      title:res.hasChanges?`偵測到 ${count} 個檔案變更`:'目前已是最新版本',
      detail:`已安裝 #${res.installedHash||'—'} · 來源 #${res.sourceHash||'—'}`,
     });
    }else{
     setUpdaterBanner({kind:'err',title:'檢查變更失敗',detail:res.error||'無法讀取來源目錄'});
    }
   }
  }catch(err:any){
   setUpdaterBanner({kind:'err',title:'檢查變更失敗',detail:err?.message||'主管服務未回應'});
  }finally{
   setUpdaterBusy('');
  }
 };

 const handleHotAction=async(action:'hot-restart'|'hot-update'|'rollback',force=false)=>{
  if(updaterBusy)return;
  setUpdaterBusy(action==='hot-restart'?'restart':action==='hot-update'?'update':'rollback');
  setUpdaterBanner(null);
  if(force)setPendingForce(null);
  try{
   const payload:Record<string,unknown>={...(force?{force:true}:{})};
   if(action==='hot-update'&&sourceDirInput.trim()){
    payload.sourceDir=sourceDirInput.trim();
   }
   const res=await run(action,payload);
   if(res?.ok){
    const {unchanged,restartIde}=hotActionNotes(res);
    const label=action==='hot-update'
     ?'已觸發背景同步並熱更新'
     :action==='rollback'
      ?'已觸發回退上一版並背景重啟'
      :'已觸發背景熱重啟';
    setUpdaterBanner({
     kind:'ok',
     title:unchanged?.title??label,
     detail:unchanged?.detail??`${restartIde?restartIde+' · ':''}Build #${res.buildHash||hostStatus?.buildHash||data.buildHash||'—'}${res.bootId?` · ${res.bootId}`:''}`,
    });
    setPendingForce(null);
    void refreshHostStatus(true);
   }else if(Number(res?.pendingReceipts)>0&&!force){
    setPendingForce({action,pendingReceipts:Number(res.pendingReceipts)});
    setUpdaterBanner({
     kind:'warn',
     title:`尚有 ${res.pendingReceipts} 筆傳送尚未確認`,
     detail:'建議稍候完成，或點選下方「強制執行」立即背景重啟。',
    });
   }else{
    setUpdaterBanner({kind:'err',title:'操作未完成',detail:res?.error||'背景主管目前無法執行此操作'});
   }
  }catch(err:any){
   setUpdaterBanner({kind:'err',title:'操作失敗',detail:err?.message||'主管服務未連線'});
  }finally{
   setUpdaterBusy('');
  }
 };

 useEffect(()=>{
  if(draggingGlass.current||throttleTimer.current!==undefined||pendingGlass.current!==undefined)return;
  setTransparency(serverTransparency);
  setPreset(serverPreset);
  lastSentGlass.current=serverTransparency;
 },[serverTransparency,serverPreset]);

 useEffect(()=>()=>{
  if(throttleTimer.current!==undefined){
   clearTimeout(throttleTimer.current);
   throttleTimer.current=undefined;
  }
 },[]);

 const avatarSrc=!avatarFallback
  ?'../assets/app-avatar.png'
  :(typeof data.avatarDataUri==='string'&&data.avatarDataUri?data.avatarDataUri:'../assets/app-avatar-64.png');
 const displayVersion=hostStatus?.version||data.version||'0.3.25';
 const displayHash=hostStatus?.buildHash||data.buildHash||'';
 const displayBootId=hostStatus?.bootId||data.bootId||'';
 const displayEngine=glassEngineLabel(hostStatus?.glassEngine??data.glassEngine);
 const hasRollback=hostStatus?.hasRollback!==false;

 return <div className="settings panel-glass-root" data-reduced-motion={s.reducedMotion||undefined}>
  <header className="settings-hero-header">
   <span className="app-avatar-ring">
    <img
     className="app-avatar"
     src={avatarSrc}
     alt="Gemini 桌寵大頭貼"
     width={44}
     height={44}
     onError={()=>{if(!avatarFallback)setAvatarFallback(true);}}/>
   </span>
   <div className="settings-hero-meta">
    <h1>Gemini 桌寵</h1>
    <p className="settings-hero-sub">
     <span>v{displayVersion}</span>
     {displayHash&&<span className="meta-chip mono">#{displayHash.slice(0,8)}</span>}
     <span className="meta-chip">{displayEngine}</span>
    </p>
   </div>
   <span className="save-status" role="status">{status}</span>
  </header>

  <Tabs.Root defaultValue="appearance" orientation="horizontal" className="settings-layout">
   <Tabs.List className="tabs" aria-label="設定分類">
    {tabs.map(([id,label,icon])=>
     <Tabs.Trigger key={id} value={id}><Icon name={icon} size={15}/>{label}</Tabs.Trigger>
    )}
   </Tabs.List>

   <Tabs.Content value="appearance">
    <h2>外觀與尺寸</h2>
    <div className="settings-group">
     <div className="settings-group-title">液態玻璃質感</div>
     <div className="transparency-control">
      <div className="glass-preset-grid" role="group" aria-label="液態玻璃預設檔">
       {GLASS_PRESET_ITEMS.map(item=>{
        const active=preset===item.id;
        return <button
         key={item.id}
         type="button"
         className="glass-preset-btn"
         data-preset={item.id}
         data-active={active?'true':undefined}
         aria-pressed={active}
         onClick={()=>selectGlassPreset(item.id)}>
         <span className="glass-preset-name">{item.label}</span>
         <span className="glass-preset-pct mono">{item.transparency}%</span>
        </button>;
       })}
      </div>
      <div className="transparency-meta" style={{alignItems:'center',flexWrap:'wrap',gap:'6px'}}>
       <label htmlFor="glass-transparency-slider" className="slider-label">
        液態玻璃通透度
       </label>
       <span style={{display:'inline-flex',alignItems:'center',gap:'8px',flexShrink:0}}>
        <output htmlFor="glass-transparency-slider" aria-live="polite" className="slider-output">
         {glassPresetOutputText(preset,transparency)}
        </output>
        <button type="button" className="scale-reset pill-chip-btn glass-reset-btn"
         disabled={preset===DEFAULT_GLASS_PRESET&&transparency===DEFAULT_GLASS_TRANSPARENCY}
         onClick={resetGlassTransparency}
         title="重設為經典（舊版）預設 (35%)">
         <Icon name="reset" size={12}/>經典（舊版）
        </button>
       </span>
      </div>
      <input id="glass-transparency-slider" type="range" className="codex-slider glass-slider"
       min={MIN_GLASS_TRANSPARENCY} max={MAX_GLASS_TRANSPARENCY} step={1}
       aria-label="液態玻璃通透度" value={transparency}
       style={{'--slider-pct':sliderPercent(transparency,MIN_GLASS_TRANSPARENCY,MAX_GLASS_TRANSPARENCY)} as React.CSSProperties}
       onPointerDown={()=>{draggingGlass.current=true;}}
       onChange={handleTransparencyChange}
       onPointerUp={commitTransparencyNow}
       onPointerCancel={commitTransparencyNow}
       onKeyUp={commitTransparencyNow}
       onBlur={commitTransparencyNow}/>
      <div className="transparency-meta">
       <span>15% 霧面</span>
       <span>沉穩清晰 ← → 極致通透</span>
       <span>100% 純透</span>
      </div>
     </div>
    </div>

    <div className="character-preview-stage">
     <PetView data={data} preview actionOverride={previewAction} actionEpoch={previewEpoch} onError={onError}/>
     <span>{labels[previewAction]??previewAction}</span>
    </div>
    <div className="actions">
     {Object.keys(data.character.actions).map(id=>
      <button type="button" key={id} aria-pressed={id===previewAction} onClick={()=>{setPreviewAction(id);setPreviewEpoch(n=>n+1);}}>
       {labels[id]??id}
      </button>
     )}
    </div>

    <div className="settings-group">
     <div className="settings-group-title">外觀與顯示</div>
     <label className="setting">
      <span>角色</span>
      <select value={s.character} onChange={e=>void configure({character:e.target.value})}>
       {data.characters.map((c:any)=><option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
     </label>
     <div className="setting">
      <span>主題模式<small className="setting-hint">自動跟隨 Windows 淺色／深色系統外觀</small></span>
      <span className="muted" style={{margin:0,flexShrink:0}}>跟隨系統</span>
     </div>
     <Toggle label="只顯示控制列" hint="收合角色，僅顯示精簡圓角藥丸" checked={compactBar} onChange={v=>void configure({mini:v})}/>
    </div>

    <div className="settings-group">
     <div className="settings-group-title">角色縮放</div>
     <div className="setting">
      <span>縮放比例</span>
      <div className="scale-stepper" role="group" aria-label="角色縮放">
       <button type="button" aria-label="縮小角色" title="縮小 10%" disabled={s.size<=MIN_SIZE} onClick={()=>stepSize(-SIZE_STEP)}>
        <Icon name="minus" size={14}/>
       </button>
       <span className="scale-value" title={`${s.size}px`} aria-live="polite">{scalePercent}%</span>
       <button type="button" aria-label="放大角色" title="放大 10%" disabled={s.size>=MAX_SIZE} onClick={()=>stepSize(SIZE_STEP)}>
        <Icon name="plus" size={14}/>
       </button>
       <button type="button" className="scale-reset" aria-label="重設為 100%" title="重設為預設大小 (100%)" disabled={s.size===DEFAULT_SIZE} onClick={()=>void configure({size:DEFAULT_SIZE})}>
        100%
       </button>
      </div>
     </div>
     <RangeSetting label={v=>`大小微調 · ${v}px`} title="也可按住 Ctrl 並在角色上捲動" min={MIN_SIZE} max={MAX_SIZE}
      value={s.size} onCommit={size=>configure({size})}/>
     <p className="scale-hint" style={{paddingBottom:'10px',margin:0}}>提示：也可在桌寵角色上按住 Ctrl＋滾輪即時縮放。</p>
    </div>

    <div className="settings-group">
     <div className="settings-group-title">字體與字級</div>
     <Toggle label="跟隨 Antigravity 介面字型" checked={!s.fontOverride} disabled={s.fontOverride&&!data.capabilities.typefaceSync} onChange={follow=>void configure({fontOverride:!follow})}/>
     <label className="setting">
      <span>本機字型</span>
      <select value={s.font.startsWith('"Cascadia')?'code':'sans'} onChange={e=>void configure({font:e.target.value==='code'?'"Cascadia Code", "Noto Sans TC", "Microsoft JhengHei UI", monospace':'"Google Sans", "Noto Sans TC", "Microsoft JhengHei UI", sans-serif'})}>
       <option value="sans">Google Sans</option>
       <option value="code">Cascadia Code</option>
      </select>
     </label>
     <RangeSetting label={v=>`字級 · ${v}px`} min={10} max={28} step={1}
      value={s.fontSize} onCommit={fontSize=>configure({fontSize})}/>
    </div>
    <p className="preview">繁體中文預覽 · Gemini 你好，今天要做些什麼？</p>
    <p className="muted">{!data.capabilities.typefaceSync?'Antigravity 字型同步目前無法使用。':data.fonts?.source} 使用本機可用字型，缺少時回退至繁體中文無襯線字型。</p>
   </Tabs.Content>

   <Tabs.Content value="interaction">
    <h2>互動與陪伴</h2>
    <div className="settings-group">
     <div className="settings-group-title">點擊回饋</div>
     <Toggle label="點擊壓扁回彈" hint="輕點角色時的彈性回饋動畫" checked={s.clickSquish} onChange={v=>void configure({clickSquish:v})}/>
     <Toggle label="點擊粒子" hint="點擊角色時綻放粒子效果" checked={s.clickParticles} onChange={v=>void configure({clickParticles:v})}/>
    </div>

    <div className="settings-group">
     <div className="settings-group-title">陪伴模式</div>
     <div className="setting">
      <span>碎碎念視窗<small className="setting-hint">
       {data.companionEnabled?'陪伴互動已開啟，可開啟視窗聊天或調整個性與記憶':'開啟獨立碎碎念視窗以啟用陪伴互動、設定個性與記憶'}
      </small></span>
      <button type="button" className="primary" style={{display:'inline-flex',alignItems:'center',gap:'6px',flexShrink:0}} onClick={()=>void run('companion-open').catch(onError)}>
       <Icon name="murmur" size={15}/>開啟碎碎念
      </button>
     </div>
    </div>

    <div className="settings-group">
     <div className="settings-group-title">動畫與待機偏好</div>
     <Toggle label="減少動畫" hint="降低動態效果與過場動畫" checked={s.reducedMotion} onChange={v=>void configure({reducedMotion:v})}/>
     <Toggle label="偶發待機動作" hint="閒置時偶爾揮手、伸懶腰或張望" checked={s.idleActions} onChange={v=>void configure({idleActions:v})}/>
     <RangeSetting label={v=>`待機動作間隔 · ${v} 秒`} min={15} max={180} step={15}
      value={s.idleFrequency??45} onCommit={idleFrequency=>configure({idleFrequency})}/>
     <RangeSetting label={v=>`動畫速度 · ${v}×`} min={0.5} max={1.5} step={0.1}
      value={s.animationSpeed??1} onCommit={animationSpeed=>configure({animationSpeed})}/>
    </div>
   </Tabs.Content>

   <Tabs.Content value="system">
    <h2>聊天與系統</h2>
    <div className="settings-group">
     <div className="settings-group-title">版本與背景熱重啟更新</div>
     <div className="version-meta-grid">
      <div className="version-meta-cell">
       <span className="version-meta-label">版本</span>
       <strong className="mono">v{displayVersion}</strong>
      </div>
      <div className="version-meta-cell">
       <span className="version-meta-label">Build Hash</span>
       <strong className="mono">{displayHash?`#${displayHash}`:'—'}</strong>
      </div>
      <div className="version-meta-cell">
       <span className="version-meta-label">液態玻璃引擎</span>
       <strong>{displayEngine}</strong>
      </div>
      <div className="version-meta-cell">
       <span className="version-meta-label">Boot ID</span>
       <strong className="mono">{displayBootId||'—'}</strong>
      </div>
     </div>

     <div className="updater-source-row">
      <input
       type="text"
       className="updater-source-input mono"
       aria-label="更新來源目錄"
       placeholder="更新來源專案目錄（例如 plugins/gemini-desktop-pet）"
       value={sourceDirInput}
       disabled={Boolean(updaterBusy)}
       onChange={e=>{setSourceDirInput(e.target.value);setSourceDirDirty(true);}}/>
      <button
       type="button"
       className="updater-btn"
       disabled={Boolean(updaterBusy)||!sourceDirDirty}
       onClick={()=>void handleSaveSourceDir()}>
       {updaterBusy==='source'?'儲存中…':'套用目錄'}
      </button>
     </div>

     <div className="updater-actions" role="group" aria-label="熱重啟與更新操作">
      <button type="button" className="updater-btn" disabled={Boolean(updaterBusy)} onClick={()=>void handleCheckUpdate()}>
       <Icon name="search" size={14}/>{updaterBusy==='check'?'檢查中…':'檢查變更'}
      </button>
      <button type="button" className="updater-btn" disabled={Boolean(updaterBusy)} onClick={()=>void handleHotAction('hot-restart')}>
       <Icon name="refresh" size={14}/>{updaterBusy==='restart'?'重啟中…':'背景熱重啟'}
      </button>
      <button type="button" className="updater-btn primary" disabled={Boolean(updaterBusy)} onClick={()=>void handleHotAction('hot-update')}>
       <Icon name="download" size={14}/>{updaterBusy==='update'?'同步更新中…':'背景同步並熱更新'}
      </button>
      <button type="button" className="updater-btn" disabled={Boolean(updaterBusy)||!hasRollback} onClick={()=>void handleHotAction('rollback')}>
       <Icon name="rollback" size={14}/>{updaterBusy==='rollback'?'回退中…':'回退上一版'}
      </button>
     </div>

     {updaterBanner&&<div className={`updater-banner updater-banner-${updaterBanner.kind}`} role="status">
      <div>
       <strong>{updaterBanner.title}</strong>
       {updaterBanner.detail&&<p>{updaterBanner.detail}</p>}
      </div>
      {pendingForce&&<button
       type="button"
       className="updater-force-btn"
       disabled={Boolean(updaterBusy)}
       onClick={()=>void handleHotAction(pendingForce.action,true)}>
       強制執行
      </button>}
     </div>}

     {checkInfo?.ok&&Array.isArray(checkInfo.changedFiles)&&checkInfo.changedFiles.length>0&&<details className="updater-diff-details">
      <summary>檢視 {checkInfo.changedFiles.length} 個差異檔案</summary>
      <ul className="updater-diff-list mono">
       {checkInfo.changedFiles.slice(0,24).map(file=><li key={file}>{file}</li>)}
       {checkInfo.changedFiles.length>24&&<li>…其餘 {checkInfo.changedFiles.length-24} 個檔案</li>}
      </ul>
     </details>}
    </div>

    <div className="settings-group">
     <div className="settings-group-title">快速聊天</div>
     <label className="setting">
      <span>送出鍵</span>
      <select value={s.sendKey} onChange={e=>void configure({sendKey:e.target.value})}>
       <option value="enter">Enter</option>
       <option value="ctrl-enter">Ctrl＋Enter</option>
      </select>
     </label>
     <div className="setting">
      <span>開啟快速聊天<small className="setting-hint">Shift＋Enter 換行；收合快聊膠囊時會自動保留草稿</small></span>
      <button type="button" style={{display:'inline-flex',alignItems:'center',gap:'6px',flexShrink:0}} onClick={()=>void run('new').catch(onError)}>
       <Icon name="starChat" size={15}/>新對話
      </button>
     </div>
    </div>

    <div className="settings-group">
     <div className="settings-group-title">通知偏好</div>
     <Toggle label="開啟通知" checked={s.notifications} onChange={v=>void configure({notifications:v})}/>
     <Toggle label="系統通知" checked={s.systemNotifications} onChange={v=>void configure({systemNotifications:v})}/>
     {(['waiting','error','done'] as const).map(kind=>
      <Toggle key={kind} label={labels[kind]} checked={s.notificationTypes.includes(kind)}
       onChange={v=>void configure({notificationTypes:v?[...s.notificationTypes,kind]:s.notificationTypes.filter((x:string)=>x!==kind)})}/>
     )}
    </div>

    <div className="settings-group">
     <div className="settings-group-title">角色包與診斷</div>
     <div className="setting">
      <span>自訂角色包<small className="setting-hint">多圖集角色包 · 固定腳底錨點 · 支援自然眨眼</small></span>
      <button type="button" style={{display:'inline-flex',alignItems:'center',gap:'6px',flexShrink:0}} onClick={()=>void run('import-character').catch(onError)}>
       <Icon name="folder" size={15}/>匯入角色包…
      </button>
     </div>
     <div className="service-list">
      {([['Bridge 連線',data.health.bridge?.ok],['背景回覆',data.capabilities.send],['新對話',data.capabilities.createWithoutProject],['活動讀取',data.capabilities.activityRead]] as const).map(([label,ok])=>
       <p key={label}><span>{label}</span><span data-online={!!ok}>{ok?'可用':'暫不可用'}</span></p>
      )}
     </div>
     <div className="setting">
      <span>診斷紀錄<small className="setting-hint">診斷保留七天，手動匯出，不含訊息內容</small></span>
      <button type="button" style={{display:'inline-flex',alignItems:'center',gap:'6px',flexShrink:0}} onClick={()=>void run('export-diagnostics').catch(onError)}>
       <Icon name="pulse" size={15}/>匯出診斷…
      </button>
     </div>
    </div>
    <details><summary>技術資訊</summary><pre>{JSON.stringify({version:displayVersion,buildHash:displayHash,bootId:displayBootId,glassEngine:hostStatus?.glassEngine??data.glassEngine,health:data.health,capabilities:data.capabilities},null,2)}</pre></details>
   </Tabs.Content>
  </Tabs.Root>
 </div>;
}
