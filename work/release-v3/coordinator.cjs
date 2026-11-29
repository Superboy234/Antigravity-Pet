const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {stageLocation}=require('./stage-location.cjs');
const {desktop231RecoveryProof}=require('./desktop231-recovery-proof.cjs');
const {desktop2312CompatibilityProof,PROOF_FILE:DESKTOP_2312_PROOF,
 desktop2321CompatibilityProof,DESKTOP_2321_PROOF}=require('./desktop2312-compat-proof.cjs');
const NAMES=['antigravity-bridge','gemini-desktop-pet','local-conversation-links'];
const SIDECARS=['antigravity-bridge/bridge','gemini-desktop-pet/companion','local-conversation-links/broker'];
const [BRIDGE,PET,LINKS]=NAMES,BASE_VERSION='0.3.0';
const COMPANION_DATA={
 [BRIDGE]:['companion','companion-scope.json','native-companion.json','native-persona.json','native-memory-rule.json'],
 [PET]:['companion']
};
const VERSION_FILES=['plugin.json','package.json','package-lock.json'];
const compileUnits=units=>units.flatMap(name=>[`src/${name}.ts`,`dist/${name}.js`,`dist/${name}.d.ts`]);
const petUnits=units=>units.flatMap(name=>[`src/${name}.ts`,`dist/${name}.js`]);
const sdkUnits=prefix=>['address','client','protocol','session'].flatMap(name=>[`${prefix}/${name}.js`,`${prefix}/${name}.d.ts`]);
const RECOVERY_BRIDGE_FILES=[...VERSION_FILES,
 ...compileUnits(['client','context','events','journal','native-candidates','platform','projects','protocol','rpc','server','service','session','storage','version','video-attachment']),
 'docs/ACTIVITY-RECOVERY.md','docs/DESKTOP-231-NATIVE-GAPS.md',
 ...compileUnits(['tests/bridge.test','tests/events.test','tests/native-candidates.test','tests/session.test','tests/managed-lifetime.test','tests/desktop231-capabilities.test']),
];
const RECOVERY_PET_FILES=[...VERSION_FILES,
 ...petUnits(['bridge','chat-receipts','core','host','io','main','native-observer','preload','tests/chat-receipts.test','tests/recovery.test','tests/native-observer.test']),
 'src/renderer.tsx','src/mini-view.tsx','dist/renderer.js','dist/mini-view.js','ui/style.css','scripts/close-inflight-electron.cjs',
 ...sdkUnits('pet/bridge-sdk'),
];
const COMPANION_RELEASE='0.3.29';
const PET_MAINTENANCE='0.3.30';
const DESKTOP_2340_PATCH='0.3.31';
const PERMISSION_CARD_PATCH='0.3.32';
const PERMISSION_FEEDBACK_PATCH='0.3.33';
const DIRECT_PERMISSION_PATCH='0.3.34';
const DESKTOP_2351_PATCH='0.3.35';
const COMPANION_PROOF_FILE='validated-companion.json';
const COMPANION_PRESERVED_FILES={
 [BRIDGE]:['hooks.json','sidecars/bridge/sidecar.json'],
 [PET]:['mcp_config.json','sidecars/companion/sidecar.json'],
};
const PATCHES={
 [DESKTOP_2351_PATCH]:{previous:DIRECT_PERMISSION_PATCH,versions:{[BRIDGE]:'0.3.33'},files:{
  [BRIDGE]:[...VERSION_FILES,...compileUnits(['version','companion-approval','service','tests/desktop2312-compatibility.test'])],
 }},
 [DIRECT_PERMISSION_PATCH]:{previous:PERMISSION_FEEDBACK_PATCH,versions:{[BRIDGE]:'0.3.32',[PET]:'0.3.24'},files:{
  [BRIDGE]:[...VERSION_FILES,...compileUnits(['permissions','protocol','service','version','tests/permissions.test'])],
  [PET]:[...VERSION_FILES,'src/main.ts','dist/main.js','src/renderer.tsx','dist/renderer.js',...sdkUnits('pet/bridge-sdk')],
 }},
 [PERMISSION_FEEDBACK_PATCH]:{previous:PERMISSION_CARD_PATCH,versions:{[PET]:'0.3.23'},files:{
  [PET]:[...VERSION_FILES,'src/main.ts','dist/main.js','src/renderer.tsx','dist/renderer.js'],
 }},
 [PERMISSION_CARD_PATCH]:{previous:DESKTOP_2340_PATCH,versions:{[BRIDGE]:'0.3.31',[PET]:'0.3.22'},files:{
  [BRIDGE]:[...VERSION_FILES,'platform/foreground.py','platform/navigate.py',
   ...compileUnits(['context','permissions','protocol','rpc','service','version','tests/permissions.test','tests/bridge.test'])],
  [PET]:[...VERSION_FILES,...petUnits(['bridge','geometry','main']),'src/renderer.tsx','dist/renderer.js','ui/style.css',
   ...sdkUnits('pet/bridge-sdk')],
 }},
 [DESKTOP_2340_PATCH]:{previous:PET_MAINTENANCE,versions:{[BRIDGE]:'0.3.30',[LINKS]:'0.3.10'},files:{
  [BRIDGE]:[...VERSION_FILES,'platform/navigate.py',
   ...compileUnits(['version','service','companion-approval','companion-native','tests/desktop2312-compatibility.test','tests/companion-native.test'])],
  [LINKS]:['plugin.json','link/broker.py','link/navigation_queue.py','link/bridge-client.cjs','tests/test_navigation_queue.py',...sdkUnits('link/bridge-sdk')],
 }},
 [PET_MAINTENANCE]:{previous:COMPANION_RELEASE,versions:{[PET]:'0.3.21'},files:{[PET]:[
  ...VERSION_FILES,...petUnits(['chat-receipts','companion/core','companion/memory','main','pet-click',
   'tests/chat-receipts.test','tests/companion.test','tests/pet-click.test']),
  'src/companion-view.tsx','dist/companion-view.js','dist/renderer.js',
  'scripts/close-inflight-electron.cjs','scripts/interaction-harness.cjs',
 ]}},
 '0.3.1':{previous:BASE_VERSION,files:{[PET]:[...VERSION_FILES,'src/main.ts','src/renderer.tsx','src/settings-view.tsx','dist/main.js','dist/renderer.js','dist/settings-view.js','ui/style.css']}},
 '0.3.2':{previous:'0.3.1',files:{
  [BRIDGE]:[...VERSION_FILES,'platform/navigate.py','docs/ACTIVITY-RECOVERY.md','docs/INTERFACES.md',
   'src/activity.ts','src/context.ts','src/protocol.ts','src/rpc.ts','src/server.ts','src/service.ts','src/version.ts','src/tests/settings.test.ts',
   'dist/activity.js','dist/activity.d.ts','dist/context.d.ts','dist/protocol.d.ts','dist/rpc.js','dist/rpc.d.ts','dist/server.js','dist/service.js','dist/version.js','dist/version.d.ts','dist/tests/settings.test.js'],
  [PET]:[...VERSION_FILES,'src/core.ts','src/main.ts','src/mini-view.tsx','src/renderer.tsx','src/tests/native-observer.test.ts',
   'dist/core.js','dist/main.js','dist/mini-view.js','dist/renderer.js','dist/tests/native-observer.test.js','pet/bridge-sdk/protocol.d.ts'],
 }},
 '0.3.3':{previous:'0.3.2',files:{
  [BRIDGE]:[...VERSION_FILES,'docs/ACTIVITY-RECOVERY.md','src/activity.ts','src/protocol.ts','src/tests/activity.test.ts',
   'dist/activity.js','dist/activity.d.ts','dist/protocol.d.ts','dist/tests/activity.test.js'],
  [PET]:[...VERSION_FILES,'src/core.ts','src/main.ts','src/renderer.tsx','src/tests/native-observer.test.ts',
   'dist/core.js','dist/main.js','dist/renderer.js','dist/tests/native-observer.test.js','pet/bridge-sdk/protocol.d.ts'],
 }},
 '0.3.4':{previous:'0.3.3',files:{
  [BRIDGE]:[...VERSION_FILES,'platform/navigate.py','docs/INTERFACES.md','src/platform.ts','src/service.ts',
   'dist/platform.js','dist/platform.d.ts','dist/service.js','dist/service.d.ts'],
  [PET]:[...VERSION_FILES,'src/geometry.ts','src/main.ts','src/pet-view.tsx','src/renderer.tsx','src/tests/v3.test.ts','ui/style.css',
   'dist/geometry.js','dist/main.js','dist/pet-view.js','dist/renderer.js','dist/tests/v3.test.js'],
 }},
 '0.3.5':{previous:'0.3.4',files:{
  [PET]:[...VERSION_FILES,'src/geometry.ts','src/main.ts','src/renderer.tsx','src/tests/v3.test.ts',
   'dist/geometry.js','dist/main.js','dist/renderer.js','dist/tests/v3.test.js'],
 }},
 '0.3.6':{previous:'0.3.5',files:{
  [PET]:[...VERSION_FILES,'src/geometry.ts','src/main.ts','src/pet-view.tsx','src/renderer.tsx','src/tests/v3.test.ts',
   'dist/geometry.js','dist/main.js','dist/pet-view.js','dist/renderer.js','dist/tests/v3.test.js'],
 }},
 '0.3.7':{previous:'0.3.6',files:{
  [BRIDGE]:[...VERSION_FILES,'docs/INTERFACES.md','src/context.ts','src/native-candidates.ts','src/tests/native-candidates.test.ts',
   'dist/context.js','dist/context.d.ts','dist/native-candidates.js','dist/native-candidates.d.ts','dist/tests/native-candidates.test.js'],
  [PET]:[...VERSION_FILES,'src/geometry.ts','src/main.ts','src/mini-view.tsx','src/tests/v3.test.ts',
   'dist/geometry.js','dist/main.js','dist/mini-view.js','dist/renderer.js','dist/tests/v3.test.js'],
 }},
 '0.3.8':{previous:'0.3.7',files:{
  [BRIDGE]:[...VERSION_FILES,'docs/INTERFACES.md','src/browser.ts','src/context.ts','src/native-candidates.ts','src/rpc.ts','src/service.ts','src/tests/native-candidates.test.ts',
   'dist/browser.js','dist/browser.d.ts','dist/context.js','dist/context.d.ts','dist/native-candidates.js','dist/native-candidates.d.ts','dist/rpc.js','dist/rpc.d.ts','dist/service.js','dist/service.d.ts','dist/tests/native-candidates.test.js'],
  [PET]:[...VERSION_FILES,'src/mini-view.tsx','dist/mini-view.js','dist/renderer.js'],
 }},
 '0.3.9':{previous:'0.3.8',files:{
  [BRIDGE]:[...VERSION_FILES,'platform/navigate.py','src/platform.ts','dist/platform.js'],
  [PET]:[...VERSION_FILES,'src/main.ts','src/navigation.ts','dist/main.js','dist/navigation.js'],
  [LINKS]:['plugin.json','link/broker.py','link/bridge-client.cjs','link/navigate.py'],
 }},
 '0.3.10':{previous:'0.3.9',files:{
  [BRIDGE]:[...VERSION_FILES,'docs/INTERFACES.md','src/context.ts','src/media.ts','src/platform.ts','src/protocol.ts','src/service.ts','src/video-attachment.ts','src/tests/bridge.test.ts',
   'dist/context.js','dist/context.d.ts','dist/media.js','dist/media.d.ts','dist/platform.js','dist/platform.d.ts','dist/protocol.js','dist/protocol.d.ts','dist/service.js','dist/service.d.ts','dist/video-attachment.js','dist/video-attachment.d.ts','dist/tests/bridge.test.js'],
  [PET]:[...VERSION_FILES,'src/bridge.ts','src/main.ts','src/mini-view.tsx','src/preload.ts','src/renderer.tsx','ui/style.css',
   'dist/bridge.js','dist/main.js','dist/mini-view.js','dist/preload.js','dist/renderer.js','pet/bridge-sdk/protocol.js','pet/bridge-sdk/protocol.d.ts'],
 }},
 '0.3.11':{previous:'0.3.10',files:{
  [BRIDGE]:[...VERSION_FILES,'docs/INTERFACES.md','src/protocol.ts','src/service.ts','src/typeface.ts',
   'dist/protocol.js','dist/protocol.d.ts','dist/service.js','dist/typeface.js','dist/typeface.d.ts'],
  [PET]:[...VERSION_FILES,'src/bridge.ts','src/fonts.ts','src/main.ts','src/renderer.tsx','src/settings-view.tsx',
   'dist/bridge.js','dist/fonts.js','dist/main.js','dist/renderer.js','dist/settings-view.js','pet/bridge-sdk/protocol.js','pet/bridge-sdk/protocol.d.ts'],
 }},
 '0.3.12':{previous:'0.3.11',files:{
  [BRIDGE]:[...VERSION_FILES,'docs/INTERFACES.md',
   ...['context','events','journal','protocol','questions','rpc','service'].flatMap(name=>[`src/${name}.ts`,`dist/${name}.js`,`dist/${name}.d.ts`]),
   'src/tests/questions.test.ts','dist/tests/questions.test.js'],
  [PET]:[...VERSION_FILES,'ui/style.css','src/renderer.tsx','dist/renderer.js',
   ...['bridge','core','geometry','main'].flatMap(name=>[`src/${name}.ts`,`dist/${name}.js`]),
   'src/tests/v3.test.ts','dist/tests/v3.test.js','pet/bridge-sdk/protocol.js','pet/bridge-sdk/protocol.d.ts'],
 }},
 '0.3.13':{previous:'0.3.12',files:{
  [BRIDGE]:[...VERSION_FILES,...['service','version'].flatMap(name=>[`src/${name}.ts`,`dist/${name}.js`,`dist/${name}.d.ts`])],
 }},
 '0.3.14':{previous:'0.3.13',files:{
  [BRIDGE]:[...VERSION_FILES,'src/version.ts','dist/version.js','dist/version.d.ts'],
 }},
 '0.3.15':{previous:'0.3.14',files:{
  [BRIDGE]:[...VERSION_FILES,'src/version.ts','dist/version.js','dist/version.d.ts'],
  [PET]:[...VERSION_FILES,'src/main.ts','src/mini-view.tsx','src/geometry.ts','src/renderer.tsx',
   'dist/main.js','dist/mini-view.js','dist/geometry.js','dist/renderer.js','ui/style.css'],
 }},
 '0.3.16':{previous:'0.3.15',files:{
  [PET]:[...VERSION_FILES,'src/main.ts','src/mini-view.tsx','src/renderer.tsx',
   'dist/main.js','dist/mini-view.js','dist/renderer.js','ui/style.css'],
 }},
 '0.3.17':{previous:'0.3.16',files:{
  [PET]:[...VERSION_FILES,'src/renderer.tsx','dist/renderer.js'],
 }},
 '0.3.18':{previous:'0.3.17',files:{
  [PET]:[...VERSION_FILES,'src/renderer.tsx','src/mini-view.tsx','dist/renderer.js','dist/mini-view.js','ui/style.css'],
  [BRIDGE]:[...VERSION_FILES,'src/context.ts','src/service.ts','src/version.ts',
   'dist/context.js','dist/context.d.ts','dist/service.js','dist/version.js','dist/version.d.ts'],
 }},
 '0.3.19':{previous:'0.3.18',files:{
  [BRIDGE]:[...VERSION_FILES,...['context','service','version','native-candidates'].flatMap(name=>[`src/${name}.ts`,`dist/${name}.js`,`dist/${name}.d.ts`])],
 }},
 '0.3.20':{previous:'0.3.19',files:{
  [BRIDGE]:[...VERSION_FILES,'src/context.ts','src/version.ts','dist/context.js','dist/version.js','dist/version.d.ts'],
 }},
 '0.3.21':{previous:'0.3.20',files:{
  [BRIDGE]:[...VERSION_FILES,'src/service.ts','src/version.ts','dist/service.js','dist/version.js','dist/version.d.ts'],
 }},
 '0.3.22':{previous:'0.3.21',files:{
  [BRIDGE]:[...VERSION_FILES,'src/service.ts','src/version.ts','dist/service.js','dist/version.js','dist/version.d.ts'],
 }},
 '0.3.23':{previous:'0.3.22',files:{
  [BRIDGE]:[...VERSION_FILES,'src/version.ts','dist/version.js','dist/version.d.ts'],
 }},
 '0.3.24':{previous:'0.3.23',files:{
  [BRIDGE]:[...VERSION_FILES,'src/version.ts','dist/version.js','dist/version.d.ts'],
 }},
 '0.3.25':{previous:'0.3.24',versions:{[BRIDGE]:'0.3.25',[PET]:'0.3.19',[LINKS]:'0.3.10'},files:{
  [BRIDGE]:RECOVERY_BRIDGE_FILES,
  [PET]:RECOVERY_PET_FILES,
  [LINKS]:['plugin.json','link/broker.py','link/navigation_queue.py','link/bridge-client.cjs','tests/test_navigation_queue.py',...sdkUnits('link/bridge-sdk')],
 }},
 '0.3.26':{previous:'0.3.24',versions:{[BRIDGE]:'0.3.26'},files:{
  [BRIDGE]:[...VERSION_FILES,...compileUnits(['service','version'])],
 }},
 '0.3.27':{previous:'0.3.26',versions:{[BRIDGE]:'0.3.27',[PET]:'0.3.19'},files:{
  [BRIDGE]:[...RECOVERY_BRIDGE_FILES,...compileUnits(['tests/desktop2312-compatibility.test','tests/scratch'])],
  [PET]:[...RECOVERY_PET_FILES,...petUnits(['tests/characters.test','tests/chat.test','tests/scratch'])],
 }},
 '0.3.28':{previous:'0.3.27',versions:{[BRIDGE]:'0.3.28'},files:{
  [BRIDGE]:[...VERSION_FILES,...compileUnits(['version','tests/desktop2312-compatibility.test'])],
 }},
 [COMPANION_RELEASE]:{previous:'0.3.27',versions:{[BRIDGE]:'0.3.29',[PET]:'0.3.20'},files:{
  [BRIDGE]:[...VERSION_FILES,
   ...compileUnits(['client','companion-approval','companion-backend','companion-contract','companion-native','companion-persona',
    'conversation-create','projects','server','service','settings','storage','version','tests/activity.test','tests/bridge.test',
    'tests/companion-backend.test','tests/companion-native.test','tests/companion-persona.test','tests/desktop2312-compatibility.test',
    'tests/managed-lifetime.test','tests/projects.test','tests/questions.test','tests/settings.test']),
   'docs/INTERFACES.md','platform/foreground.py','platform/navigate.py',
   ...['check-native-candidates-live','check-public-activity-live','live-activity-once','live-attachments-once',
    'live-conversation-mention-once','live-project-route-once','live-workspace-context-once'].map(name=>`scripts/${name}.cjs`),
  ],
  [PET]:[...VERSION_FILES,'assets/character.json','ui/style.css',
   ...petUnits(['bridge','core','host','main','mcp','pet-click','companion/backend','companion/core','companion/host','companion/memory',
    'companion/presentation','companion/storage','prepare-companion-memory-restore','tests/companion.test','tests/core.test','tests/managed-lifetime.test',
    'tests/pet-click.test','tests/visibility.test','visibility']),
   ...['companion-view','pet-view','renderer','settings-view'].flatMap(name=>[`src/${name}.tsx`,`dist/${name}.js`]),
   ...['ANTIGRAVITY-INTERFACES','IMPLEMENTATION','VALIDATION'].map(name=>`docs/${name}.md`),
   ...['build-renderer','interaction-harness','live-concurrent-activity-once','live-native-wait-once','notice-navigation-live',
    'observe-live-pet','recovery-harness','resource-profile','smoke','sync-bridge-sdk','verify-character-package'].map(name=>`scripts/${name}.cjs`),
   ...sdkUnits('pet/bridge-sdk'),'pet/bridge-sdk/companion-contract.js','pet/bridge-sdk/companion-contract.d.ts',
  ],
 }},
};
const patchFor=version=>Object.hasOwn(PATCHES,version)?PATCHES[version]:undefined;
const componentVersion=(version,name)=>patchFor(version)?.versions?.[name]??version;
const GATES=['background-chat','live-activity','drag-and-hit-testing','mini-chat','character-quality','migration-and-rollback','resource-profile'];
const clone=x=>x===undefined?undefined:JSON.parse(JSON.stringify(x));
function read(file,fallback){try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}catch{return fallback;}}
function atomic(file,value){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const temporary=file+'.'+crypto.randomUUID()+'.tmp',fd=fs.openSync(temporary,'wx',0o600);
 try{
  try{fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(temporary,file);
 }catch(error){
  try{fs.unlinkSync(temporary);}catch{/* Keep the original write error. */}
  throw error;
 }
}
function strict(file,fallback){if(!fs.existsSync(file))return fallback;const value=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid-json-object');return value;}
function within(target,parent){const a=path.resolve(target),b=path.resolve(parent),rel=path.relative(b,a);if(!rel||rel.startsWith('..')||path.isAbsolute(rel))throw Error('unsafe-target-path');return a;}
function noLinks(target){let current=path.resolve(target);while(true){if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw Error('symlink-target-path');const parent=path.dirname(current);if(parent===current)return;current=parent;}}
function copyTree(source,target,include=()=>true){const stat=fs.lstatSync(source);if(stat.isSymbolicLink())throw Error('symlink-not-supported');if(stat.isDirectory()){fs.mkdirSync(target,{recursive:true});for(const name of fs.readdirSync(source))if(include(name))copyTree(path.join(source,name),path.join(target,name),include);}else if(stat.isFile()){fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(source,target);}}
function inventory(root,include=()=>true){const result=[];function visit(dir){for(const name of fs.readdirSync(dir).sort()){if(!include(name))continue;const file=path.join(dir,name),st=fs.lstatSync(file);if(st.isSymbolicLink())throw Error('symlink-not-supported');if(st.isDirectory())visit(file);else if(st.isFile())result.push({path:path.relative(root,file).replace(/\\/g,'/'),bytes:st.size,sha256:crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')});}}visit(root);return result;}
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function deploymentLayout(layout){const {sources,...target}=layout??{};return target;}
function ownEntries(config){return {plugins:Object.fromEntries(NAMES.map(n=>[n,clone(config.plugins?.[n])??null])),sidecars:Object.fromEntries(SIDECARS.map(n=>[n,clone(config.sidecars?.[n])??null]))};}
function restoreOwn(config,saved){const out=clone(config);for(const group of ['plugins','sidecars']){out[group]??={};for(const [name,value] of Object.entries(saved[group]))if(value===null)delete out[group][name];else out[group][name]=clone(value);}return out;}
function commandPath(value){if(/[\r\n"%!&|<>^]/.test(value))throw Error('unsupported-runtime-command-path');return /\s/.test(value)?'"'+value.replace(/\\/g,'/')+'"':value.replace(/\\/g,'/');}
const SOURCE_ENTRIES=['plugin.json','package.json','package-lock.json','requirements.lock','tsconfig.json','README.md','Install.ps1','mcp_config.json','hooks.json','dist','src','assets','docs','platform','rules','scripts','sidecars','skills','ui','pet','link'];
const sourceInclude=name=>!name.startsWith('.')&&!['node_modules','__pycache__','inbox','diagnostics','runtime','backups','stages'].includes(name)&&!/(?:\.pyc|\.log|\.dmp)$/i.test(name)&&!['access.json','runtime.json','state.json','validated-capabilities.json'].includes(name);
const runtimeInclude=name=>!name.startsWith('.')&&!['Crashpad','Cache','GPUCache','DawnCache','logs'].includes(name)&&!/(?:\.log|\.dmp)$/i.test(name);
function stageFiles(source,target){for(const name of SOURCE_ENTRIES){const file=path.join(source,name);if(fs.existsSync(file))copyTree(file,path.join(target,name),sourceInclude);}}
const fileHash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function verifyVideoRuntimes(value){
 const entries=['ffmpeg','ffprobe'].map(name=>{
  const row=value?.[name];
  if(typeof row?.path!=='string'||!path.isAbsolute(row.path)||path.extname(row.path).toLowerCase()!=='.exe'||
   typeof row.sha256!=='string'||!/^[a-f0-9]{64}$/.test(row.sha256))throw Error('release-gate-pending:desktop-2.31-video-runtime');
  noLinks(row.path);
  if(!fs.existsSync(row.path)||!fs.statSync(row.path).isFile()||fileHash(row.path)!==row.sha256)
   throw Error('release-gate-pending:desktop-2.31-video-runtime');
  return [name,{path:row.path,sha256:row.sha256}];
 });
 return Object.fromEntries(entries);
}
function runtimeInventory(runtimes){return {node:fileHash(runtimes.node),python:fileHash(runtimes.python),pythonw:fs.existsSync(path.join(path.dirname(runtimes.python),'pythonw.exe'))?fileHash(path.join(path.dirname(runtimes.python),'pythonw.exe')):null,electron:inventory(path.dirname(runtimes.electron),runtimeInclude)};}
function planDigest(plan){const {packageHash,...body}=plan;return digest(body);}
function verifyCompanionSource(plan,stage){
 const source=plan.companionQaSource;
 const bridge=path.join(stage,'plugins',BRIDGE);
 const {NATIVE_DESKTOP_2321,nativeAdapterFingerprint}=require(path.join(bridge,'dist/companion-approval.js'));
 if(!/^[a-f0-9]{64}$/.test(source?.packageHash??'')||source.desktop?.appVersion!=='2.32.1'||
    source.desktop.exeSha256!==NATIVE_DESKTOP_2321.executable||source.desktop.appAsarSha256!==NATIVE_DESKTOP_2321.asar||
    source.desktop.languageServerSha256!==NATIVE_DESKTOP_2321.languageServer||
    source.electronSha256!==plan.runtimeFiles?.electron?.find(row=>row.path==='electron.exe')?.sha256||
    source.adapterSha256!==nativeAdapterFingerprint(bridge))throw Error('companion-candidate-source-mismatch');
}
function validMcpPromptProof(value){
 const prefix='context.operation.mcp.';
 if(typeof value!=='string'||!value.startsWith(prefix)||value.length>13000)return false;
 const encoded=value.slice(prefix.length);
 let parsed;
 try{parsed=JSON.parse(encoded);}catch{return false;}
 if(!Array.isArray(parsed)||parsed.length!==3||JSON.stringify(parsed)!==encoded)return false;
 const [serverName,name,args]=parsed;
 if(![serverName,name].every(v=>typeof v==='string'&&v.trim()&&v.length<=240)||!Array.isArray(args)||args.length>16)return false;
 if(args.some(pair=>!Array.isArray(pair)||pair.length!==2||typeof pair[0]!=='string'||!pair[0].trim()||pair[0].length>128||
   ['__proto__','constructor','prototype'].includes(pair[0])||typeof pair[1]!=='boolean'))return false;
 return new Set(args.map(([field])=>field)).size===args.length;
}
function validSystemSlashProof(value){
 return typeof value==='string'&&/^context\.operation\.system\.[a-z][a-z0-9_-]{0,63}$/.test(value)&&
  !['browser','browser-vision','btw'].includes(value.slice('context.operation.system.'.length));
}
function validatedProof(file){
 if(!file)return null;
 const mediaFormats=['pdf','doc','xls','ppt','docx','xlsx','pptx','zip','wav','mp3','m4a','aac','ogg','flac','opus','weba','mp4','webm'];
 const mediaProofs=[...mediaFormats,'drop','paste'].map(format=>'context.file.'+format);
 const input=read(file,{}),allowed=['chat.send','chat.createOutside','context.file','context.file.csv','context.file.md','context.file.json','context.file.png','context.file.jpeg','context.file.webp','context.folder','context.mention','context.operation','context.browser','projects.apply',...mediaProofs];
 if(input.apiVersion!==1||input.bridgeVersion!=='0.3.0'||input.appVersion!=='2.29.0'||input.appHash!=='aeef43022376d8659f9c6aba6561bb5b33a80ce4cc96f89c02107db98d611b51'||!Array.isArray(input.capabilities)||input.capabilities.some(c=>!allowed.includes(c)&&!validMcpPromptProof(c)&&!validSystemSlashProof(c)))throw Error('unsupported-capability-proof');
 const mcpScope=input.capabilities.some(validMcpPromptProof)?' MCP prompts are scoped to the listed native servers, names and argument schemas.':'';
 const imageScope=['png','jpeg','webp'].some(format=>input.capabilities.includes('context.file.'+format))?' Image attachments are scoped to individually verified formats.':'';
 const slashScope=input.capabilities.some(validSystemSlashProof)?' Native system slash commands are scoped to the listed no-argument commands.':'';
 const browserScope=input.capabilities.includes('context.browser')?' Native Browser is scoped to existing local conversations and remains subject to current policy and Chrome readiness.':'';
 const mediaScope=mediaProofs.some(proof=>input.capabilities.includes(proof))?' Other attachments and input methods require individual verification.':'';
 return {apiVersion:1,bridgeVersion:'0.3.0',appVersion:input.appVersion,appHash:input.appHash,capabilities:[...new Set(input.capabilities)],scope:'Desktop user chat, verified local text attachments and Folder, Conversation/Rules/workspace path mentions, native Skills and Workflows, and verified local project routes.'+mcpScope+imageScope+slashScope+browserScope+mediaScope};
}
function snapshotFile(source,target){if(fs.existsSync(source)){copyTree(source,target);return true;}return false;}
class Coordinator {
 constructor(layout,host){this.layout=layout;this.host=host;}
 async exclusive(action){if(typeof this.host.withUpgradeLock!=='function')throw Error('upgrade-lock-host-unavailable');return this.host.withUpgradeLock(async lease=>{if(this.locked)throw Error('upgrade-busy');this.locked=true;this.lease=lease;try{return await action();}finally{this.locked=false;this.lease=undefined;}});}
 assertLocked(){if(!this.locked)throw Error('upgrade-lock-required');this.lease?.assertHeld();}
 activeFile(){return path.join(this.layout.backups,'active-transaction.json');}
 active(){return strict(this.activeFile(),null);}
 begin(kind,backup,state){if(this.active())throw Error('unfinished-upgrade-recovery-required');const value={version:1,kind,backup,planId:state.planId,stateHash:fileHash(path.join(backup,'backup.json')),phase:kind==='install'?'installing':'restoring',preserveCompanionInPlace:true,at:new Date().toISOString()};atomic(this.activeFile(),value);return value;}
 end(){this.assertLocked();fs.unlinkSync(this.activeFile());}
 recordPluginCopy(transaction,name,source){
  transaction.pendingPlugin={name,source};
  atomic(this.activeFile(),transaction);
 }
 clearPluginCopy(transaction){
  delete transaction.pendingPlugin;
  atomic(this.activeFile(),transaction);
 }
 preserveIncompletePlugin(dir,state,transaction){
  const pending=transaction.pendingPlugin;
  if(!pending)return;
  if(!NAMES.includes(pending.name)||!['stage','backup'].includes(pending.source))throw Error('invalid-plugin-copy-intent');
  const plugins=path.join(this.layout.config,'plugins');
  const target=within(path.join(plugins,pending.name),plugins);
  noLinks(target);
  if(!fs.existsSync(target))return;
  const manifest=read(path.join(target,'plugin.json'),{});
  if(manifest.name===pending.name)return;
  if(manifest.name!==undefined)throw Error('plugin-target-ownership-mismatch');
  const actual=inventory(target);
  const matches=(expected,source)=>{
   if(!Array.isArray(expected))return false;
   const byPath=new Map(expected.map(file=>[file.path,file]));
   return actual.every(entry=>{
    const reference=byPath.get(entry.path);
    if(!reference||entry.bytes>reference.bytes)return false;
    if(entry.bytes===reference.bytes)return entry.sha256===reference.sha256;
    const original=within(path.join(source,entry.path),source);
    noLinks(original);
    if(!fs.existsSync(original)||fileHash(original)!==reference.sha256)return false;
    const partial=fs.readFileSync(within(path.join(target,entry.path),target));
    return fs.readFileSync(original).subarray(0,entry.bytes).equals(partial);
   });
  };
  const previous=matches(state.integrity.plugins[pending.name],path.join(dir,'plugins',pending.name));
  const staged=!previous&&state.stagedPackages&&matches(state.stagedPackages.files[pending.name],stageLocation(path.join(state.stagedPackages.root,'plugins',pending.name)));
  if(!previous&&!staged)throw Error('partial-plugin-unrecognized');
  // Preserve the proven partial copy before restoring a complete directory.
  const parked=within(path.join(dir,'partial-plugin-'+pending.name+'-'+crypto.randomUUID()),dir);
  this.assertAppStopped();
  fs.renameSync(target,parked);
 }
 validateBackup(dir,expectedHash){this.assertLocked();within(dir,this.layout.backups);if(fs.lstatSync(dir).isSymbolicLink()||!expectedHash||fileHash(path.join(dir,'backup.json'))!==expectedHash)throw Error('backup-integrity-mismatch');const state=strict(path.join(dir,'backup.json'),null);if((state?.version!==BASE_VERSION&&!patchFor(state?.version))||!/^[-a-f0-9]{36}$/.test(state.planId??'')||!state.integrity||digest(Object.keys(state.entries?.plugins??{}).sort())!==digest([...NAMES].sort())||digest(Object.keys(state.entries?.sidecars??{}).sort())!==digest([...SIDECARS].sort()))throw Error('invalid-backup');for(const name of NAMES)for(const group of ['plugins','data']){const expected=state.integrity[group][name];if(state[group][name]&&digest(inventory(path.join(dir,group,name)))!==digest(expected))throw Error('backup-integrity-mismatch');if(!state[group][name]&&expected!==null)throw Error('invalid-backup');}if(fileHash(path.join(dir,'registry.json'))!==state.integrity.registry)throw Error('backup-integrity-mismatch');return state;}
 archiveCurrent(dir,transaction){
  this.assertLocked();
  if(transaction.archiveSeal!==undefined&&!transaction.archive)throw Error('archive-integrity-mismatch');
  if(transaction.archive){
   const archive=within(transaction.archive,dir);
   const file=path.join(archive,'archive-complete.json');
   noLinks(file);
   if(fs.existsSync(file)){
    const seal=fileHash(file),archiveData=path.join(archive,'data');
    noLinks(archiveData);
    const marker=read(file,null);
    if(!marker||marker.planId!==transaction.planId||!fs.existsSync(archiveData)||
       transaction.archiveSeal!==undefined&&transaction.archiveSeal!==seal||
       digest(inventory(archiveData))!==digest(marker.files))throw Error('archive-integrity-mismatch');
    this.sealArchive(transaction,seal);
    return archive;
   }
   // Only a transaction recorded before its first restore can restart the copy.
   if(transaction.archiveSeal!==undefined||transaction.archiveCopying!==true)throw Error('archive-integrity-mismatch');
  }
  const archive=within(path.join(dir,'post-upgrade-'+Date.now()+'-'+crypto.randomUUID()),dir);
  const archiveData=path.join(archive,'data');
  fs.mkdirSync(archiveData,{recursive:true});
  this.host.privateDirectory(archive);
  transaction.archive=archive;
  transaction.archiveCopying=true;
  atomic(this.activeFile(),transaction);
  for(const name of NAMES){
   const current=within(this.layout.data[name],this.layout.dataRoot);
   noLinks(current);
   if(fs.existsSync(current))copyTree(current,path.join(archiveData,name));
  }
  const file=path.join(archive,'archive-complete.json');
  atomic(file,{planId:transaction.planId,files:inventory(archiveData)});
  this.sealArchive(transaction,fileHash(file));
  return archive;
 }
 sealArchive(transaction,seal){
  if(transaction.archiveSeal===seal&&transaction.archiveCopying===undefined)return;
  transaction.archiveSeal=seal;
  delete transaction.archiveCopying;
  atomic(this.activeFile(),transaction);
 }
 prepare(destination,runtimes,proofFile){
  if(fs.existsSync(stageLocation(destination)))throw Error('stage-already-exists');this.host.verifyRuntimes(runtimes);
  fs.mkdirSync(destination,{recursive:true});const id=crypto.randomUUID(),stage=path.resolve(destination),plugins=path.join(stage,'plugins');
  for(const name of NAMES){const target=path.join(plugins,name);stageFiles(this.layout.sources[name],target);const manifest=read(path.join(target,'plugin.json'),{});if(manifest.name!==name||manifest.version!=='0.3.0')throw Error('source-version-mismatch');}
  const target=name=>path.join(this.layout.config,'plugins',name),runtime=within(path.join(this.layout.runtime,'builds',id),this.layout.runtime),node=path.join(runtime,'node.exe'),electron=path.join(runtime,'electron','electron.exe');
  const bridge=path.join(plugins,NAMES[0]),pet=path.join(plugins,NAMES[1]),links=path.join(plugins,NAMES[2]);
  // One generated SDK, copied verbatim; no independent transport implementation.
  for(const sdk of [path.join(pet,'pet','bridge-sdk'),path.join(links,'link','bridge-sdk')]){fs.mkdirSync(sdk,{recursive:true});for(const file of ['client.js','client.d.ts','session.js','session.d.ts','address.js','address.d.ts','protocol.js','protocol.d.ts'])fs.copyFileSync(path.join(bridge,'dist',file),path.join(sdk,file));}
  atomic(path.join(bridge,'sidecars/bridge/sidecar.json'),{command:node,args:[path.join(target(NAMES[0]),'dist/server.js')],env:{AGY_BRIDGE_PYTHON:runtimes.python},restart_policy:'on-failure',display_name:'Antigravity Bridge'});
  const hookGroup={enabled:true};for(const event of ['SessionStart','PreInvocation','PostInvocation','PostToolUse','Stop']){const hook={type:'command',command:commandPath(node)+' dist/hook.js '+event,timeout:3};hookGroup[event]=event==='PostToolUse'?[{matcher:'.*',hooks:[hook]}]:[hook];}atomic(path.join(bridge,'hooks.json'),{'antigravity-bridge':hookGroup});
  const staleHooks=path.join(pet,'hooks.json');if(fs.existsSync(staleHooks))fs.unlinkSync(staleHooks);
  atomic(path.join(pet,'sidecars/companion/sidecar.json'),{command:node,args:[path.join(target(NAMES[1]),'dist/host.js')],env:{GEMINI_PET_ELECTRON:electron},restart_policy:'on-failure',display_name:'Gemini Desktop Pet'});
  atomic(path.join(pet,'mcp_config.json'),{mcpServers:{'pet-actions':{command:node,args:['${PLUGIN_ROOT}/dist/mcp.js']}}});
  atomic(path.join(links,'sidecars/broker/sidecar.json'),{command:runtimes.python,args:[path.join(target(NAMES[2]),'link/broker.py')],env:{PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8',AGY_LINK_NODE:node},restart_policy:'on-failure',display_name:'Local Conversation Links'});
  for(const name of NAMES)this.host.validate(path.join(plugins,name));
  const plan={version:'0.3.0',id,createdAt:new Date().toISOString(),stage,layout:this.layout,runtimes,runtimeFiles:runtimeInventory(runtimes),validatedCapabilities:validatedProof(proofFile),installedRuntimes:{node,electron,python:runtimes.python},packages:Object.fromEntries(NAMES.map(name=>[name,inventory(path.join(plugins,name))]))};plan.packageHash=planDigest(plan);atomic(path.join(stage,'release-plan.json'),plan);return plan;
 }
 preparePetPatch(destination,baseline){return this.preparePatch(destination,baseline,'0.3.1');}
 preparePatch(destination,baseline,version,companionQaSource){
  const patch=patchFor(version);
  if(!patch)throw Error('invalid-patch-version');
  if(fs.existsSync(stageLocation(destination)))throw Error('stage-already-exists');
  const base=this.load(baseline,patch.previous),stage=path.resolve(destination),packages={};
  for(const [name,files] of Object.entries(patch.files)){
   const previous=this.componentRelease(base,name),target=path.join(stage,'plugins',name);
   copyTree(stageLocation(path.join(previous.stage,'plugins',name)),target);
   for(const file of files)copyTree(path.join(this.layout.sources[name],file),path.join(target,file));
   const manifest=read(path.join(target,'plugin.json'),{});
   if(manifest.name!==name||manifest.version!==componentVersion(version,name))throw Error('source-version-mismatch');
   this.host.validate(target);
   packages[name]=inventory(target);
   if(version===COMPANION_RELEASE||version===PET_MAINTENANCE){
    const application=rows=>rows.filter(row=>!COMPANION_PRESERVED_FILES[name].includes(row.path));
    if(digest(application(packages[name]))!==digest(application(inventory(this.layout.sources[name]))))
     throw Error('companion-candidate-differs-from-sealed-source:'+name);
   }
  }
  if(version==='0.3.25'||version==='0.3.27')for(const [name,relative] of [[PET,'pet/bridge-sdk'],[LINKS,'link/bridge-sdk']]){
   if(!Object.hasOwn(packages,name))continue;
   for(const file of sdkUnits(relative)){
    if(fileHash(path.join(stage,'plugins',name,file))!==fileHash(path.join(stage,'plugins',BRIDGE,'dist',path.basename(file))))
     throw Error('bridge-sdk-mismatch:'+name+':'+path.basename(file));
   }
  }
  const plan={...base,version,id:crypto.randomUUID(),createdAt:new Date().toISOString(),stage,layout:this.layout,
   baseline:{stage:base.stage,packageHash:base.packageHash},packages,
   ...([COMPANION_RELEASE,PET_MAINTENANCE].includes(version)&&{companionQaSource})};
  if(version===COMPANION_RELEASE)verifyCompanionSource(plan,stage);
  if(version===PET_MAINTENANCE)require('./pet-maintenance-proof.cjs').verifyCandidate(plan);
  plan.packageHash=planDigest(plan);atomic(path.join(stage,'release-plan.json'),plan);return plan;
 }
 previousRelease(plan){
  const previous=read(stageLocation(path.join(plan.baseline.stage,'release-plan.json')),null);
  if(!previous||planDigest(previous)!==plan.baseline.packageHash||previous.packageHash!==plan.baseline.packageHash||previous.version!==patchFor(plan.version)?.previous||previous.stage!==plan.baseline.stage)throw Error('patch-baseline-mismatch');
  return previous;
 }
 componentRelease(plan,name){
  while(!Object.hasOwn(plan.packages,name))plan=this.previousRelease(plan);
  return plan;
 }
 load(stage,expectedVersion){
  stage=stageLocation(stage);
  noLinks(stage);
  const plan=read(path.join(stage,'release-plan.json'),null);
  const patch=patchFor(plan?.version);
  if(!plan||!/^[-a-f0-9]{36}$/.test(plan.id??'')||(plan.version!==BASE_VERSION&&!patch)||expectedVersion&&plan.version!==expectedVersion||typeof plan.stage!=='string'||plan.stage!==path.resolve(plan.stage)||stageLocation(plan.stage)!==stage||planDigest(plan)!==plan.packageHash)throw Error('invalid-release-plan');
  const legacyPetCandidate=plan?.version==='0.3.18'&&!Object.hasOwn(plan.packages??{},BRIDGE);
  const names=patch?Object.keys(patch.files).filter(name=>!legacyPetCandidate||name!==BRIDGE):NAMES;
  if(digest(Object.keys(plan.packages))!==digest(names))throw Error('invalid-release-components');
  for(const name of names){
   const root=path.join(stage,'plugins',name);
   if(digest(inventory(root))!==digest(plan.packages[name]))throw Error('staged-package-changed');
   if(patch?.versions&&read(path.join(root,'plugin.json'),{})?.version!==componentVersion(plan.version,name))throw Error('source-version-mismatch');
  }
  // Source locations affect preparation only. Historical plans keep their
  // original source locations and package hash after a repository move.
  if(digest(deploymentLayout(plan.layout))!==digest(deploymentLayout(this.layout)))throw Error('target-layout-changed');
  if(plan.version===COMPANION_RELEASE)verifyCompanionSource(plan,stage);
  if(plan.version===PET_MAINTENANCE)require('./pet-maintenance-proof.cjs').verifyCandidate(plan);
  if(patch){
   const base=this.load(plan.baseline.stage,patch.previous);
   if(base.packageHash!==plan.baseline.packageHash||digest(plan.installedRuntimes)!==digest(base.installedRuntimes)||digest(plan.runtimeFiles)!==digest(base.runtimeFiles)||digest(plan.runtimes)!==digest(base.runtimes))throw Error('patch-baseline-mismatch');
   for(const name of names){
    const files=patch.files[name];
    const unchanged=rows=>rows.filter(row=>!files.includes(row.path));
    if(digest(unchanged(plan.packages[name]))!==digest(unchanged(this.componentRelease(base,name).packages[name])))throw Error('patch-files-outside-scope:'+name);
   }
  }else{
   this.host.verifyRuntimes(plan.runtimes);
   if(digest(runtimeInventory(plan.runtimes))!==digest(plan.runtimeFiles))throw Error('runtime-source-changed');
  }
  return plan;
 }
 gates(plan,file){
  if([COMPANION_RELEASE,PET_MAINTENANCE,DESKTOP_2340_PATCH,PERMISSION_CARD_PATCH,PERMISSION_FEEDBACK_PATCH,DIRECT_PERMISSION_PATCH,DESKTOP_2351_PATCH].includes(plan.version))noLinks(file);
  const acceptance=read(file,{});
  if(acceptance.packageHash!==plan.packageHash)throw Error('acceptance-does-not-match-build');
  if(plan.version===DESKTOP_2351_PATCH)
   return require('./desktop2351-proof.cjs').desktop2351Proof(plan,acceptance,stageLocation(path.join(plan.stage,'plugins',BRIDGE)));
  if(plan.version===DIRECT_PERMISSION_PATCH){
   const previous=this.gates(this.previousRelease(plan),path.resolve(__dirname,'../../evidence/gemini-desktop-pet/0.3.23/install-decision.json'));
   return require('./permission-card-release.cjs').directPermissionProof(plan,acceptance,previous,stageLocation(path.join(plan.stage,'plugins',BRIDGE)));
  }
  if(plan.version===PERMISSION_FEEDBACK_PATCH){
   require('./permission-card-release.cjs').verifyPermissionFeedback(plan,acceptance);
   return this.gates(this.previousRelease(plan),path.resolve(__dirname,'../../evidence/antigravity-bridge/0.3.31/install-decision-rc5.json'));
  }
  if(plan.version===PERMISSION_CARD_PATCH)
   return require('./permission-card-release.cjs').permissionCardProof(plan,acceptance,stageLocation(path.join(plan.stage,'plugins',BRIDGE)));
  if(plan.version===DESKTOP_2340_PATCH&&acceptance.installDecision==='user-requested-direct-install'){
   if(Object.keys(acceptance).length!==2)throw Error('invalid-direct-install-record');
   return;
  }
  if(plan.version===COMPANION_RELEASE){
   return require('../../tools/release/companion-release-intake.cjs').companionReleaseAcceptance(plan,this,acceptance.companionReleaseProof);
  }
  for(const gate of GATES){
   const entry=acceptance.gates?.[gate];
   const waived=['0.3.27','0.3.28'].includes(plan.version)&&gate==='drag-and-hit-testing'&&entry?.status==='waived';
   const disabled=[PET_MAINTENANCE,DESKTOP_2340_PATCH].includes(plan.version)&&require('./pet-maintenance-proof.cjs').disabledGates.includes(gate);
   if((disabled?entry?.status!=='disabled-on-host':entry?.status!=='passed'&&!waived)||!Array.isArray(entry.evidence)||!entry.evidence.length)
    throw Error('release-gate-pending:'+gate);
   for(const evidence of entry.evidence){
    if(typeof evidence.path!=='string'||!fs.existsSync(evidence.path)||fileHash(evidence.path)!==evidence.sha256)
     throw Error('release-evidence-changed:'+gate);
   }
   if(waived){
    const record=entry.evidence.find(evidence=>evidence.path===acceptance.physicalDragWaiver);
    const waiver=record&&read(record.path,null);
    const petPackageHash=this.componentRelease(plan,PET).packageHash;
    if(waiver?.schemaVersion!==1||waiver.packageHash!==petPackageHash||waiver.gate!==gate||
       waiver.source!=='user-request'||waiver.decision!=='skip-physical-test'||waiver.physicalDragRun!==false)
     throw Error('release-gate-pending:'+gate);
   }
  }
  if(plan.version===PET_MAINTENANCE)return require('./pet-maintenance-proof.cjs').verifyAcceptance(plan,acceptance);
  if(plan.version==='0.3.25'||plan.version==='0.3.27'){
   const version=require(stageLocation(path.join(plan.stage,'plugins',BRIDGE,'dist/version.js')));
   const target=plan.version==='0.3.27'?{appVersion:'2.31.2',appHash:version.DESKTOP_2312_HASH}:undefined;
   return desktop231RecoveryProof(plan,acceptance,version,read,verifyVideoRuntimes,target);
  }
  if(['0.3.26','0.3.28'].includes(plan.version)){
   const version=require(stageLocation(path.join(plan.stage,'plugins',BRIDGE,'dist/version.js')));
   const previous=this.previousRelease(plan);
   const baselineVersion=require(stageLocation(path.join(previous.stage,'plugins',BRIDGE,'dist/version.js')));
   const compatibility=plan.version==='0.3.28'?desktop2321CompatibilityProof:desktop2312CompatibilityProof;
   return compatibility(plan,acceptance,version,baselineVersion.DESKTOP_231_CAPABILITIES,read);
  }
  if(plan.version==='0.3.12'){
   const evidence=acceptance.gates['live-activity'].evidence.find(entry=>entry.path===acceptance.nativeQuestionReport);
   const report=evidence&&read(evidence.path,{});
   if(report?.packageHash!==plan.packageHash||report?.appHash!==plan.validatedCapabilities?.appHash||
      report?.question?.trustedClick!==true||report.question.sameStep!==true||report.question.resumed!==true||
      report.question.shown!==true||report.question.closed!==true||report.question.inputs!==1||report.question.attempts!==1)throw Error('release-gate-pending:question-answer');
  }
  if(['0.3.21','0.3.22','0.3.23','0.3.24'].includes(plan.version)){
   const questionBuild=plan.version==='0.3.24'?this.previousRelease(plan):plan;
   const attachmentBuild=questionBuild.version==='0.3.23'?this.previousRelease(questionBuild):questionBuild;
   const {BRIDGE_VERSION,DESKTOP_231_HASH,DESKTOP_231_IMAGES}=require(stageLocation(path.join(plan.stage,'plugins',BRIDGE,'dist/version.js')));
   const capabilities=[];
   if(acceptance.desktop231BaselineProof!==undefined){
    const evidence=acceptance.gates['background-chat'].evidence.find(row=>row.path===acceptance.desktop231BaselineProof);
    const baseline=evidence&&read(evidence.path,{});
    const approved=['chat.send','context.file','context.file.png','context.file.jpg','activity.read','context.file.txt','context.folder'];
    if(questionBuild.version!=='0.3.23'||attachmentBuild.version!=='0.3.22'||baseline?.apiVersion!==1||
       baseline.packageHash!==attachmentBuild.packageHash||baseline.bridgeVersion!==attachmentBuild.version||
       baseline.appVersion!=='2.31.0'||baseline.appHash!==DESKTOP_231_HASH||
       !Array.isArray(baseline.capabilities)||baseline.capabilities.length!==approved.length||
       !approved.every(name=>baseline.capabilities.includes(name)))
     throw Error('release-gate-pending:desktop-2.31-baseline-proof');
    capabilities.push(...approved);
   }else{
    const imageBuild=attachmentBuild.version==='0.3.22'?this.previousRelease(attachmentBuild):attachmentBuild;
    const evidence=acceptance.gates['background-chat'].evidence.find(row=>row.path===acceptance.nativeImagesReport);
    const report=evidence&&read(evidence.path,{});
    const formats=DESKTOP_231_IMAGES.filter(format=>{
     const row=report?.cases?.[format];
     return row?.passed===true&&row.selectedViaPlus===true&&row.nativePayload===true&&
      row.pixelOnly===true&&row.inputs===1&&row.replies===1&&row.matched===1;
    });
    if(report?.packageHash!==imageBuild.packageHash||report.appVersion!=='2.31.0'||report.appHash!==DESKTOP_231_HASH||
       report.bridgeVersion!==imageBuild.version||report.unverifiedExcluded!==true||!formats.length)
     throw Error('release-gate-pending:desktop-2.31-native-images');
    capabilities.push('chat.send','context.file',...formats.map(format=>'context.file.'+format));
    if(formats.some(format=>report.cases[format].activityCycle===true))capabilities.push('activity.read');
    if(attachmentBuild.version==='0.3.22'){
     const attachmentEvidence=acceptance.gates['background-chat'].evidence.find(row=>row.path===acceptance.desktop231AttachmentsReport);
     const attachments=attachmentEvidence&&read(attachmentEvidence.path,{});
     const {DESKTOP_231_ATTACHMENTS}=require(stageLocation(path.join(plan.stage,'plugins',BRIDGE,'dist/version.js')));
     const enabled=Object.entries(DESKTOP_231_ATTACHMENTS).filter(([kind])=>{
      const row=attachments?.cases?.[kind];
      return row?.passed===true&&row.selectedViaPlus===true&&row.nativePayload===true&&
       row.fixtureContents===(kind==='txt'?1:2)&&row.inputs===1&&row.replies===1&&row.matched===1;
     });
     if(attachments?.packageHash!==attachmentBuild.packageHash||attachments.appVersion!=='2.31.0'||attachments.appHash!==DESKTOP_231_HASH||
        attachments.bridgeVersion!==attachmentBuild.version||attachments.unverifiedExcluded!==true||!enabled.length)
      throw Error('release-gate-pending:desktop-2.31-native-attachments');
     capabilities.push(...enabled.map(([,proof])=>proof));
    }
   }
   if(questionBuild.version==='0.3.23'){
    const evidence=acceptance.gates['live-activity'].evidence.find(row=>row.path===acceptance.desktop231QuestionReport);
    const report=evidence&&read(evidence.path,{});
    const question=report?.question;
    if(report?.packageHash!==questionBuild.packageHash||report.appVersion!=='2.31.0'||report.appHash!==DESKTOP_231_HASH||
       report.bridgeVersion!==questionBuild.version||report.unverifiedExcluded!==true||!capabilities.includes('activity.read')||
       question?.nativeAndUiMatch!==true||question.trustedClick!==true||question.sameStep!==true||question.nativeReceipt!==true||
       question.resumed!==true||question.closed!==true||question.inputs!==1||question.attempts!==1)
     throw Error('release-gate-pending:desktop-2.31-question');
    capabilities.push('question.answer');
   }
   if(plan.version==='0.3.24'){
    const evidence=acceptance.gates['background-chat'].evidence.find(row=>row.path===acceptance.desktop231CreateReport);
    const created=evidence&&read(evidence.path,{});
    if(created?.packageHash!==plan.packageHash||created.appVersion!=='2.31.0'||created.appHash!==DESKTOP_231_HASH||
       created.bridgeVersion!==BRIDGE_VERSION||created.unverifiedExcluded!==true||created.trustedClick!==true||
       created.startCalls!==1||created.messageCalls!==1||created.userInputs!==1||created.firstMessageExact!==true||
       created.assistantReplies!==1||created.foregroundUnchanged!==true||created.foregroundTransitions!==0||created.outsideProject!==true||
       created.sameCid!==true||created.summaryRegistered!==true)
     throw Error('release-gate-pending:desktop-2.31-create');
    capabilities.push('chat.createOutside');
   }
   return {apiVersion:1,bridgeVersion:BRIDGE_VERSION,appVersion:'2.31.0',appHash:DESKTOP_231_HASH,capabilities};
  }
  if(['0.3.13','0.3.14','0.3.15','0.3.16','0.3.17','0.3.18','0.3.19','0.3.20'].includes(plan.version)){
   const file=acceptance.desktop230Report;
   const evidence=acceptance.gates['live-activity'].evidence.find(entry=>entry.path===file);
   const report=evidence&&read(evidence.path,{});
   const scopesBuild=plan.version==='0.3.20'?this.previousRelease(plan):plan;
   const contextBuild=scopesBuild.version==='0.3.19'?this.previousRelease(scopesBuild):scopesBuild;
   const arrowBuild=contextBuild.version==='0.3.18'?this.previousRelease(contextBuild):contextBuild;
   const motionBuild=arrowBuild.version==='0.3.17'?this.previousRelease(arrowBuild):arrowBuild;
   const projectBuild=motionBuild.version==='0.3.16'?this.previousRelease(motionBuild):motionBuild;
   const createBuild=projectBuild.version==='0.3.15'?this.previousRelease(projectBuild):projectBuild;
   const proofBuild=createBuild.version==='0.3.14'?this.previousRelease(createBuild):createBuild;
   const {DESKTOP_230_HASH,BRIDGE_VERSION}=require(stageLocation(path.join(projectBuild.stage,'plugins',BRIDGE,'dist/version.js')));
   if(report?.packageHash!==proofBuild.packageHash||report.appHash!==DESKTOP_230_HASH||
      report.appVersion!=='2.30.0'||report.bridgeVersion!==proofBuild.version)throw Error('release-gate-pending:desktop-2.30');
   const capabilities=[];
   if(report.activity?.idleBefore===true&&report.activity.waiting===true&&report.activity.idleAfter===true)capabilities.push('activity.read');
   if(report.backgroundSend?.accepted===true&&report.backgroundSend.userInputs===1&&report.backgroundSend.foregroundUnchanged===true)capabilities.push('chat.send');
   if(capabilities.includes('activity.read')&&report.question?.trustedClick===true&&report.question.sameStep===true&&
      report.question.resumed===true&&report.question.inputs===1&&report.question.attempts===1)capabilities.push('question.answer');
   if(!capabilities.length)throw Error('release-gate-pending:desktop-2.30-capabilities');
   if(createBuild.version==='0.3.14'){
    const createEvidence=acceptance.gates['background-chat'].evidence.find(entry=>entry.path===acceptance.desktop230CreateReport);
    const created=createEvidence&&read(createEvidence.path,{});
    if(created?.packageHash!==createBuild.packageHash||created.appHash!==DESKTOP_230_HASH||created.appVersion!=='2.30.0'||created.bridgeVersion!==createBuild.version||
       created.trustedClick!==true||created.startCalls!==1||created.messageCalls!==1||created.userInputs!==1||
       created.firstMessageExact!==true||created.assistantReplies!==1||created.foregroundUnchanged!==true||created.outsideProject!==true||
       created.sameCid!==true||created.summaryRegistered!==true)throw Error('release-gate-pending:desktop-2.30-create');
    capabilities.push('chat.createOutside');
   }
   if(projectBuild.version==='0.3.15'){
    const projectEvidence=acceptance.gates['background-chat'].evidence.find(entry=>entry.path===acceptance.desktop230ProjectReport);
    const project=projectEvidence&&read(projectEvidence.path,{});
    if(project?.packageHash!==projectBuild.packageHash||project.appHash!==DESKTOP_230_HASH||project.appVersion!=='2.30.0'||project.bridgeVersion!==BRIDGE_VERSION||
       project.trustedProjectClick!==true||project.trustedClick!==true||project.projectSelections!==1||project.startCalls!==1||project.messageCalls!==1||
       project.userInputs!==1||project.firstMessageExact!==true||project.assistantReplies!==1||project.sameCid!==true||project.summaryRegistered!==true||
       project.projectMatches!==true||project.defaultEnvironment!==true||project.workspaceMatches!==true||project.foregroundUnchanged!==true)throw Error('release-gate-pending:desktop-2.30-project');
    capabilities.push('projects.apply');
    const uiEvidence=acceptance.gates['mini-chat'].evidence.find(entry=>entry.path===acceptance.desktop230ComposerReport);
    const composer=uiEvidence&&read(uiEvidence.path,{});
    if(composer?.packageHash!==projectBuild.packageHash||composer.appHash!==DESKTOP_230_HASH||composer.toolbarAligned!==true||composer.notificationWidthMatches!==true||
       composer.sameStyle!==true||composer.fixedWindow!==true||composer.noCloseButton!==true||
       composer.emptyOutsideCloses!==true||composer.nonemptyOutsideKeepsDraft!==true||composer.wrapsAtHeightLimit!==true||
       composer.fadeWhenMoreBelow!==true||composer.noFadeAtEnd!==true)throw Error('release-gate-pending:desktop-2.30-composer');
   }
   if(motionBuild.version==='0.3.16'){
    const animationEvidence=acceptance.gates['mini-chat'].evidence.find(entry=>entry.path===acceptance.animationReport);
    const motion=animationEvidence&&read(animationEvidence.path,{});
    if(motion?.packageHash!==motionBuild.packageHash||motion.composer?.open!==true||motion.composer?.close!==true||
       motion.composer?.draftKept!==true||motion.composer?.focusStayedOutside!==true||motion.notices?.below!==true||motion.notices?.above!==true||
       motion.notices?.flip!==true||motion.notices?.collapseAbove!==true||motion.notices?.collapseBelow!==true||
       motion.notices?.rapidToggle!==true||motion.notices?.arrowMatches!==true||motion.reducedMotion!==true)throw Error('release-gate-pending:overlay-motion');
   }
   if(arrowBuild.version==='0.3.17'){
    const arrowEvidence=acceptance.gates['mini-chat'].evidence.find(entry=>entry.path===acceptance.noticeArrowReport);
    const arrow=arrowEvidence&&read(arrowEvidence.path,{});
    if(arrow?.packageHash!==arrowBuild.packageHash||arrow.notices?.arrowHeldOnCollapseAbove!==true||
       arrow.notices?.arrowHeldOnCollapseBelow!==true||arrow.notices?.rapidToggle!==true||
       arrow.reducedMotionIconRestored!==true)throw Error('release-gate-pending:notice-collapse-arrow');
   }
   if(contextBuild.version==='0.3.18'){
    const uiEvidence=acceptance.gates['mini-chat'].evidence.find(entry=>entry.path===acceptance.inlineContextReport);
    const ui=uiEvidence&&read(uiEvidence.path,{});
    const nativeBridge=Object.hasOwn(contextBuild.packages,BRIDGE);
    const uiBuild=nativeBridge?this.load(acceptance.inlineContextStage,'0.3.18'):contextBuild;
    if(digest(uiBuild.packages[PET])!==digest(contextBuild.packages[PET])||ui?.packageHash!==uiBuild.packageHash||ui.inlineContext?.sameRow!==true||ui.inlineContext?.sendUnchanged!==true||
       ui.inlineContext?.removalKeepsDraft!==true||ui.notices?.behindCharacterBothWays!==true||ui.notices?.fullOpacityInTransit!==true||
       ui.notices?.arrowHeldOnCollapseAbove!==true||ui.notices?.arrowHeldOnCollapseBelow!==true||ui.reducedMotion!==true)throw Error('release-gate-pending:inline-context-motion');
    if(nativeBridge){
     const evidence=acceptance.gates['background-chat'].evidence.find(entry=>entry.path===acceptance.nativeContextReport);
     const live=evidence&&read(evidence.path,{});
     const {BRIDGE_VERSION:version}=require(stageLocation(path.join(contextBuild.stage,'plugins',BRIDGE,'dist/version.js')));
     const passed=(entry,scope)=>entry?.passed===true&&entry.scope===scope&&entry.selectedInline===true&&entry.inputs===1&&entry.replies===1;
     if(live?.packageHash!==contextBuild.packageHash||live.appHash!==DESKTOP_230_HASH||live.bridgeVersion!==version||
        !passed(live.mention,'rule')||!passed(live.operation,'recipe')||live.unverifiedExcluded!==true)throw Error('release-gate-pending:desktop-2.30-native-context');
     capabilities.push('context.mention','context.operation');
     if(scopesBuild.version==='0.3.19'){
      const entry=acceptance.gates['background-chat'].evidence.find(row=>row.path===acceptance.nativeContextScopesReport);
      const scoped=entry&&read(entry.path,{});
      const {BRIDGE_VERSION:scopedVersion,DESKTOP_230_CONTEXT_SCOPES}=require(stageLocation(path.join(scopesBuild.stage,'plugins',BRIDGE,'dist/version.js')));
      const scopeTypes={'context.mention.conversation':'conversation','context.mention.file':'file',
       'context.mention.folder':'directory','context.operation.skill':'slashCommand'};
      const verified=DESKTOP_230_CONTEXT_SCOPES.filter(proof=>passed(scoped?.cases?.[proof],scopeTypes[proof])&&scoped.cases[proof].matched===1);
      if(scoped?.packageHash!==scopesBuild.packageHash||scoped.appHash!==DESKTOP_230_HASH||scoped.bridgeVersion!==scopedVersion||
         scoped.unverifiedExcluded!==true||!verified.length)throw Error('release-gate-pending:desktop-2.30-native-context-scopes');
      if(plan.version==='0.3.20'){
       const entry=acceptance.gates['background-chat'].evidence.find(row=>row.path===acceptance.nativeAttachmentsReport);
       const attachments=entry&&read(entry.path,{});
       const {BRIDGE_VERSION:attachmentVersion,DESKTOP_230_ATTACHMENTS}=require(stageLocation(path.join(plan.stage,'plugins',BRIDGE,'dist/version.js')));
       const enabled=DESKTOP_230_ATTACHMENTS.filter(proof=>{
        const kind=proof==='context.file'?'txt':'folder',row=attachments?.cases?.[kind];
        return row?.passed===true&&row.selectedViaPlus===true&&row.nativePayload===true&&
         row.fixtureContents===(kind==='txt'?1:2)&&row.inputs===1&&row.replies===1&&row.matched===1;
       });
       if(attachments?.packageHash!==plan.packageHash||attachments.appHash!==DESKTOP_230_HASH||attachments.bridgeVersion!==attachmentVersion||
          attachments.unverifiedExcluded!==true||!enabled.length)throw Error('release-gate-pending:desktop-2.30-native-attachments');
       return {apiVersion:1,bridgeVersion:attachmentVersion,appVersion:'2.30.0',appHash:DESKTOP_230_HASH,capabilities:[...capabilities,...verified,...enabled]};
      }
      return {apiVersion:1,bridgeVersion:scopedVersion,appVersion:'2.30.0',appHash:DESKTOP_230_HASH,capabilities:[...capabilities,...verified]};
     }
     return {apiVersion:1,bridgeVersion:version,appVersion:'2.30.0',appHash:DESKTOP_230_HASH,capabilities};
    }
   }
   return {apiVersion:1,bridgeVersion:BRIDGE_VERSION,appVersion:'2.30.0',appHash:DESKTOP_230_HASH,capabilities};
  }
 }
 verifyDesktopCompatibility(plan,proof){
  if(plan.version===DESKTOP_2351_PATCH){
   const desktop={executable:this.host.desktopExecutableFingerprint(),asar:this.host.desktopFingerprint(),
    languageServer:this.host.desktopLanguageServerFingerprint()};
   if(digest(desktop)!==digest(proof?.companion?.desktop??null))throw Error('installed-antigravity-fingerprint-mismatch');
   return;
  }
  if([DESKTOP_2340_PATCH,PERMISSION_CARD_PATCH,PERMISSION_FEEDBACK_PATCH,DIRECT_PERMISSION_PATCH].includes(plan.version)){
   const bridge=stageLocation(path.join(this.componentRelease(plan,BRIDGE).stage,'plugins',BRIDGE,'dist'));
   const {matchesNativeDesktop}=require(path.join(bridge,'companion-approval.js'));
   const {desktopVersionForFingerprint}=require(path.join(bridge,'version.js'));
   const desktop={executable:this.host.desktopExecutableFingerprint(),asar:this.host.desktopFingerprint(),
    languageServer:this.host.desktopLanguageServerFingerprint()};
   if(desktopVersionForFingerprint(desktop.asar)!=='2.34.0'||!matchesNativeDesktop(desktop))
    throw Error('installed-antigravity-fingerprint-mismatch');
   if(plan.version!==DESKTOP_2340_PATCH&&digest(desktop)!==digest(proof.companion.desktop))
    throw Error('installed-antigravity-fingerprint-mismatch');
   return;
  }
  if(plan.version===PET_MAINTENANCE){
   const desktop=plan.companionQaSource.desktop;
   if(this.host.desktopExecutableFingerprint()!==desktop.exeSha256||this.host.desktopFingerprint()!==desktop.appAsarSha256||
     this.host.desktopLanguageServerFingerprint()!==desktop.languageServerSha256)throw Error('installed-antigravity-fingerprint-mismatch');
   return;
  }
  if(plan.version===COMPANION_RELEASE){
   const source=plan.companionQaSource,desktop=source?.desktop;
   const {legacy,companion}=proof??{};
   if(!desktop||legacy?.apiVersion!==1||legacy.packageHash!==plan.packageHash||legacy.bridgeVersion!==plan.version||
      legacy.appVersion!==desktop.appVersion||legacy.appHash!==desktop.appAsarSha256||
      legacy.languageServerSha256!==desktop.languageServerSha256||!Array.isArray(legacy.capabilities)||!legacy.capabilities.length||
      companion?.schemaVersion!==1||companion.bridgeVersion!==plan.version||companion.adapterSha256!==source.adapterSha256||
      companion.desktop?.executable!==desktop.exeSha256||companion.desktop.asar!==desktop.appAsarSha256||
      companion.desktop.languageServer!==desktop.languageServerSha256)
    throw Error('companion-release-proof-mismatch');
   if(this.host.desktopExecutableFingerprint()!==desktop.exeSha256)throw Error('installed-antigravity-executable-fingerprint-mismatch');
   if(this.host.desktopFingerprint()!==desktop.appAsarSha256)throw Error('installed-antigravity-fingerprint-mismatch');
   if(this.host.desktopLanguageServerFingerprint()!==desktop.languageServerSha256)
    throw Error('installed-antigravity-language-server-fingerprint-mismatch');
   return;
  }
  if(['0.3.26','0.3.27','0.3.28'].includes(plan.version)&&(!proof?.appHash||this.host.desktopFingerprint()!==proof.appHash))
   throw Error('installed-antigravity-fingerprint-mismatch');
  if(plan.version==='0.3.28'&&(!proof?.languageServerSha256||this.host.desktopLanguageServerFingerprint()!==proof.languageServerSha256))
   throw Error('installed-antigravity-language-server-fingerprint-mismatch');
 }
 assertAppStopped(){this.assertLocked();if(this.host.appRunning())throw Error('antigravity-still-running-no-change');this.host.assertOwnedProcessesStopped?.();noLinks(path.join(this.layout.config,'config.json'));noLinks(this.layout.dataRoot);noLinks(this.layout.backups);}
 assertOwnedTarget(name){if(!NAMES.includes(name))throw Error('invalid-plugin-target');const target=within(path.join(this.layout.config,'plugins',name),path.join(this.layout.config,'plugins'));noLinks(target);if(fs.existsSync(target)){if(read(path.join(target,'plugin.json'),{}).name!==name)throw Error('plugin-target-ownership-mismatch');}return target;}
 verifyPatchBase(plan){
  const base=this.previousRelease(plan);
  for(const name of NAMES){
   const installed=inventory(this.assertOwnedTarget(name)).filter(row=>!/(?:^|\/)__pycache__\/[^/]+\.pyc$/.test(row.path));
   const component=this.componentRelease(base,name),frozen=component.packages[name];
   if(digest(installed)!==digest(frozen)&&!(name===BRIDGE&&component.version===DESKTOP_2340_PATCH&&this.matchesForegroundHotfix(component,frozen,installed)))
    throw Error('installed-plugin-does-not-match-baseline:'+name);
  }
  const runtime=within(path.dirname(plan.installedRuntimes.node),this.layout.runtime);
  noLinks(runtime);
  if(read(path.join(runtime,'runtime-manifest.json'),{}).planId!==path.basename(runtime)||fileHash(plan.installedRuntimes.node)!==plan.runtimeFiles.node||digest(inventory(path.dirname(plan.installedRuntimes.electron),runtimeInclude))!==digest(plan.runtimeFiles.electron))throw Error('installed-runtime-changed');
  const metadata=path.join(this.layout.data[PET],'v2-install.json');noLinks(metadata);
  if(read(metadata,{}).runtime!==runtime)throw Error('installed-pet-runtime-mismatch');
 }
 matchesForegroundHotfix(base,frozen,installed){
  const archive=path.resolve(__dirname,'../../outputs/history/releases/gemini-pet-release/0.3.31/foreground-hotfix');
  const manifest=path.join(archive,'HOTFIX.json');
  if(!fs.existsSync(manifest))return false;
  noLinks(manifest);
  const hotfix=strict(manifest,null);
  if(hotfix?.packageHash!==base.packageHash||hotfix.plugin!==BRIDGE||hotfix.version!==componentVersion(base.version,BRIDGE)||
    !Array.isArray(hotfix.files)||hotfix.files.length!==2)return false;
  const files=new Map(hotfix.files.map(row=>[row.path,row]));
  for(const asset of ['navigate.py','foreground.py']){
   const relative='platform/'+asset,row=files.get(relative),source=path.join(archive,asset);
   if(!row||row.asset!==asset||frozen.find(entry=>entry.path===relative)?.sha256!==row.previousSha256)return false;
   noLinks(source);
   if(!fs.existsSync(source)||fs.statSync(source).size!==row.bytes||fileHash(source)!==row.sha256)return false;
  }
  const patched=frozen.map(row=>files.has(row.path)?{path:row.path,bytes:files.get(row.path).bytes,sha256:files.get(row.path).sha256}:row);
  return digest(patched)===digest(installed);
 }
 backup(plan){this.assertLocked();const dir=within(path.join(this.layout.backups,new Date().toISOString().replace(/[:.]/g,'-')+'-'+plan.id),this.layout.backups);fs.mkdirSync(dir,{recursive:true});this.host.privateDirectory(dir);
  const config=strict(path.join(this.layout.config,'config.json'),{}),state={version:plan.version,planId:plan.id,packageHash:plan.packageHash,at:new Date().toISOString(),entries:ownEntries(config),plugins:{},data:{},previousInstall:strict(path.join(this.layout.backups,'last-install.json'),null),integrity:{plugins:{},data:{}},stagedPackages:{root:plan.stage,files:plan.packages}};
  // Full private snapshots are recovery evidence; normal rollback only merges owned keys.
  snapshotFile(path.join(this.layout.config,'config.json'),path.join(dir,'private-config.json'));
  for(const name of NAMES){const installed=this.assertOwnedTarget(name);state.plugins[name]=snapshotFile(installed,path.join(dir,'plugins',name));const data=within(this.layout.data[name],this.layout.dataRoot);noLinks(data);state.data[name]=snapshotFile(data,path.join(dir,'data',name));}
  this.host.registrySnapshot(path.join(dir,'registry.json'));for(const name of NAMES)for(const group of ['plugins','data'])state.integrity[group][name]=state[group][name]?inventory(path.join(dir,group,name)):null;state.integrity.registry=fileHash(path.join(dir,'registry.json'));atomic(path.join(dir,'backup.json'),state);return {dir,state};
 }
 async install(stage,acceptanceFile){const plan=this.load(stage);this.gates(plan,acceptanceFile);return this.exclusive(()=>this.installLocked(stage,acceptanceFile));}
 installLocked(stage,acceptanceFile){const plan=this.load(stage);const releaseProof=this.gates(plan,acceptanceFile);if(this.active())throw Error('unfinished-upgrade-recovery-required');this.assertAppStopped();this.verifyDesktopCompatibility(plan,releaseProof);this.host.checkRegistryOwner();for(const name of NAMES)this.assertOwnedTarget(name);
  const patch=patchFor(plan.version),components=Object.keys(plan.packages);
  if(patch)this.verifyPatchBase(plan);
  const bridgeTarget=path.join(this.layout.config,'plugins',NAMES[0]);if(fs.existsSync(bridgeTarget)&&!fs.existsSync(path.join(this.layout.backups,'last-install.json')))throw Error('unrecognized-existing-bridge');
  const backup=this.backup(plan),transaction=this.begin('install',backup.dir,backup.state);atomic(path.join(backup.dir,'transaction.json'),{phase:'backed-up',planId:plan.id});
  try{
   this.validateBackup(backup.dir,transaction.stateHash);
   if(!patch)this.installRuntime(plan);
   for(const name of components){
    this.assertAppStopped();
    const target=this.assertOwnedTarget(name);
    this.recordPluginCopy(transaction,name,'stage');
    if(fs.existsSync(target)){within(target,path.join(this.layout.config,'plugins'));fs.rmSync(target,{recursive:true,force:true});}
    this.host.install(stageLocation(path.join(stage,'plugins',name)));
    const installed=this.assertOwnedTarget(name);
    for(const file of plan.packages[name])if(fileHash(within(path.join(installed,file.path),installed))!==file.sha256)throw Error('installed-package-mismatch:'+name);
    this.host.validate(installed);
    this.clearPluginCopy(transaction);
   }
   this.assertAppStopped();
   this.verifyDesktopCompatibility(plan,releaseProof);
   if(patch){
    if(components.includes(PET))atomic(path.join(this.layout.data[PET],'v2-install.json'),{version:componentVersion(plan.version,PET),backup:backup.dir,runtime:path.dirname(plan.installedRuntimes.node)});
    if(plan.version==='0.3.12')this.activateQuestionProof(plan);
    const companionRelease=[COMPANION_RELEASE,PERMISSION_CARD_PATCH,DIRECT_PERMISSION_PATCH,DESKTOP_2351_PATCH].includes(plan.version);
    const legacyProof=companionRelease?releaseProof.legacy:releaseProof;
    if(legacyProof&&components.includes(BRIDGE)){
     const proofFile=[PERMISSION_CARD_PATCH,DIRECT_PERMISSION_PATCH].includes(plan.version)?'validated-capabilities-2.34.0-zh-cn.json':`validated-capabilities-${legacyProof.appVersion}.json`;
     const file=path.join(this.layout.data[BRIDGE],proofFile);noLinks(file);atomic(file,legacyProof);
    }
    if(companionRelease){
     const file=path.join(this.layout.data[BRIDGE],COMPANION_PROOF_FILE);noLinks(file);atomic(file,releaseProof.companion);
    }
    this.restorePatchConfig(backup.state,components);
   }else{
    this.writeRuntimeMetadata(plan,backup.dir);this.host.registerScheme(this.assertOwnedTarget('local-conversation-links'),plan.installedRuntimes.python,this.layout.data['local-conversation-links']);
    const config=strict(path.join(this.layout.config,'config.json'),{});config.plugins??={};config.sidecars??={};let bridgeNeeded=false;
    for(const name of ['gemini-desktop-pet','local-conversation-links']){const old=backup.state.entries.plugins[name];config.plugins[name]={...(config.plugins[name]??{}),enabled:old?.enabled!==false};const key=name+'/'+(name==='gemini-desktop-pet'?'companion':'broker'),oldSidecar=backup.state.entries.sidecars[key];config.sidecars[key]={...(config.sidecars[key]??{}),...(oldSidecar?.projectId!==undefined?{projectId:oldSidecar.projectId}:{}),...(oldSidecar?.schemaVersion!==undefined?{schemaVersion:oldSidecar.schemaVersion}:{}),enabled:oldSidecar?.enabled!==false};bridgeNeeded||=config.plugins[name].enabled&&config.sidecars[key].enabled;}
    config.plugins['antigravity-bridge']={...(config.plugins['antigravity-bridge']??{}),enabled:bridgeNeeded};config.sidecars['antigravity-bridge/bridge']={...(config.sidecars['antigravity-bridge/bridge']??{}),enabled:bridgeNeeded};atomic(path.join(this.layout.config,'config.json'),config);
   }
   atomic(path.join(backup.dir,'transaction.json'),{phase:'installed',planId:plan.id});atomic(path.join(this.layout.backups,'last-install.json'),{version:plan.version,backup:backup.dir,stage:plan.stage,planId:plan.id,stateHash:transaction.stateHash});this.end();return {installed:components,backup:backup.dir,restartRequired:true};
  }catch(error){try{this.restoreTransaction(transaction);atomic(path.join(backup.dir,'transaction.json'),{phase:'rolled-back-after-failure',code:'install-failed'});this.restorePreviousPointer(backup.state);this.end();}catch{atomic(path.join(backup.dir,'transaction.json'),{phase:'recovery-required',code:'restore-failed'});throw Error('install-failed-automatic-restore-incomplete:'+backup.dir);}throw error;}
 }
 installRuntime(plan){this.assertLocked();const destination=within(path.dirname(plan.installedRuntimes.node),this.layout.runtime),expected=path.join(this.layout.runtime,'builds',plan.id);if(destination!==expected)throw Error('runtime-target-mismatch');noLinks(destination);
  if(fs.existsSync(destination)){const marker=read(path.join(destination,'runtime-manifest.json'),{});if(marker.planId!==plan.id)throw Error('runtime-version-directory-already-exists');if(fileHash(path.join(destination,'node.exe'))!==plan.runtimeFiles.node||digest(inventory(path.join(destination,'electron'),runtimeInclude))!==digest(plan.runtimeFiles.electron))throw Error('installed-runtime-changed');return;}
  const staging=within(destination+'.staging',this.layout.runtime);if(fs.existsSync(staging)){noLinks(staging);if(read(path.join(staging,'staging-owner.json'),{}).planId!==plan.id)throw Error('runtime-staging-ownership-mismatch');within(staging,this.layout.runtime);fs.rmSync(staging,{recursive:true,force:true});}
  fs.mkdirSync(staging,{recursive:true});this.host.privateDirectory(staging);atomic(path.join(staging,'staging-owner.json'),{planId:plan.id});
  try{fs.copyFileSync(plan.runtimes.node,path.join(staging,'node.exe'));copyTree(path.dirname(plan.runtimes.electron),path.join(staging,'electron'),runtimeInclude);if(fileHash(path.join(staging,'node.exe'))!==plan.runtimeFiles.node||digest(inventory(path.join(staging,'electron')))!==digest(plan.runtimeFiles.electron))throw Error('runtime-copy-mismatch');const license=path.join(path.dirname(plan.runtimes.node),'LICENSE');if(fs.existsSync(license))fs.copyFileSync(license,path.join(staging,'NODE-LICENSE'));atomic(path.join(staging,'runtime-manifest.json'),{version:'0.3.0',planId:plan.id,sourceNode:plan.runtimes.node,sourceElectron:plan.runtimes.electron,python:plan.runtimes.python});fs.renameSync(staging,destination);}
  catch(error){if(read(path.join(staging,'staging-owner.json'),{}).planId===plan.id){within(staging,this.layout.runtime);fs.rmSync(staging,{recursive:true,force:true});}throw error;}
 }
 writeRuntimeMetadata(plan,backup){this.assertLocked();const petData=this.layout.data['gemini-desktop-pet'],bridgeData=this.layout.data['antigravity-bridge'],linkData=this.layout.data['local-conversation-links'];
  for(const dir of [petData,bridgeData,linkData]){within(dir,this.layout.dataRoot);noLinks(dir);this.host.privateDirectory(dir);}
  atomic(path.join(petData,'v2-install.json'),{version:'0.3.0',backup,runtime:path.dirname(plan.installedRuntimes.node)});atomic(path.join(bridgeData,'runtime-config.json'),{python:plan.installedRuntimes.python});
  atomic(path.join(linkData,'install.json'),{version:'0.3.0',python:plan.installedRuntimes.python,node:plan.installedRuntimes.node,plugin:path.join(this.layout.config,'plugins','local-conversation-links'),backup});
  if(plan.validatedCapabilities)atomic(path.join(bridgeData,'validated-capabilities.json'),plan.validatedCapabilities);
 }
 activateQuestionProof(plan){
  this.assertLocked();
  const proof=path.join(this.layout.data[BRIDGE],'validated-capabilities.json');noLinks(proof);
  const installed=strict(proof,plan.validatedCapabilities);
  if(installed?.appHash!==plan.validatedCapabilities.appHash||installed.appVersion!=='2.29.0'||
     installed.bridgeVersion!=='0.3.0'||installed.apiVersion!==1||!Array.isArray(installed.capabilities))throw Error('invalid-installed-capability-proof');
  atomic(proof,{...installed,capabilities:[...new Set([...installed.capabilities,'question.answer'])]});
 }
 restoreQuestionProof(dir,name='validated-capabilities.json'){
  this.assertLocked();
  const proof=path.join(this.layout.data[BRIDGE],name);noLinks(proof);
  const saved=path.join(dir,'data',BRIDGE,name);
  if(fs.existsSync(saved))atomic(proof,strict(saved,null));
  else if(fs.existsSync(proof))fs.unlinkSync(proof);
 }
 restorePreviousPointer(state){const file=path.join(this.layout.backups,'last-install.json');if(state.previousInstall)atomic(file,state.previousInstall);else if(fs.existsSync(file))fs.unlinkSync(file);}
 restorePatchConfig(state,names){
  const file=path.join(this.layout.config,'config.json');
  const plugins=Object.fromEntries(names.map(name=>[name,state.entries.plugins[name]]));
  const sidecars=Object.fromEntries(SIDECARS.filter(key=>names.includes(key.split('/')[0])).map(key=>[key,state.entries.sidecars[key]]));
  atomic(file,restoreOwn(strict(file,{}),{plugins,sidecars}));
 }
 restoreTransaction(transaction){
  this.assertAppStopped();
  if(transaction?.version!==1||!['install','rollback'].includes(transaction.kind))throw Error('invalid-transaction');
  const dir=within(transaction.backup,this.layout.backups);
  noLinks(dir);
  const state=this.validateBackup(dir,transaction.stateHash);
  if(state.planId!==transaction.planId)throw Error('transaction-backup-mismatch');
  this.host.checkRegistryOwner();
  transaction.phase='restoring';
  atomic(this.activeFile(),transaction);
  const archive=this.archiveCurrent(dir,transaction);
  this.preserveIncompletePlugin(dir,state,transaction);
  this.clearPluginCopy(transaction);
  this.restore(dir,state,transaction);
  return {state,dir,archive};
 }
 restore(dir,state,transaction){this.assertAppStopped();this.host.checkRegistryOwner();
  const patch=patchFor(state.version),components=state.version==='0.3.18'?Object.keys(state.stagedPackages.files):patch?Object.keys(patch.files):NAMES;
  for(const name of [...components].reverse()){
   this.assertAppStopped();
   const target=this.assertOwnedTarget(name);
   if(!state.plugins[name])this.host.removeRegistration(name);
   else this.recordPluginCopy(transaction,name,'backup');
   if(fs.existsSync(target)){within(target,path.join(this.layout.config,'plugins'));fs.rmSync(target,{recursive:true,force:true});}
   if(state.plugins[name]){
    this.host.install(path.join(dir,'plugins',name));
    if(digest(inventory(target))!==digest(state.integrity.plugins[name]))throw Error('restored-plugin-mismatch:'+name);
    this.clearPluginCopy(transaction);
   }
  }
  if(patch){
   this.assertAppStopped();
   const file='v2-install.json',target=path.join(this.layout.data[PET],file);noLinks(target);
   if(components.includes(PET))atomic(target,strict(path.join(dir,'data',PET,file),null));
   if(state.version==='0.3.12')this.restoreQuestionProof(dir);
   if(['0.3.13','0.3.14','0.3.15','0.3.18','0.3.19','0.3.20'].includes(state.version)&&components.includes(BRIDGE))this.restoreQuestionProof(dir,'validated-capabilities-2.30.0.json');
   if(['0.3.21','0.3.22','0.3.23','0.3.24','0.3.25'].includes(state.version)&&components.includes(BRIDGE))this.restoreQuestionProof(dir,'validated-capabilities-2.31.0.json');
   if(['0.3.26','0.3.27'].includes(state.version))this.restoreQuestionProof(dir,DESKTOP_2312_PROOF);
   if(['0.3.28',COMPANION_RELEASE].includes(state.version))this.restoreQuestionProof(dir,DESKTOP_2321_PROOF);
   if(state.version===COMPANION_RELEASE)this.restoreQuestionProof(dir,COMPANION_PROOF_FILE);
   if(state.version===DESKTOP_2351_PATCH){
    this.restoreQuestionProof(dir,'validated-capabilities-2.35.1.json');
    this.restoreQuestionProof(dir,COMPANION_PROOF_FILE);
   }
   if([DESKTOP_2340_PATCH,PERMISSION_CARD_PATCH,DIRECT_PERMISSION_PATCH].includes(state.version)){
    this.restoreQuestionProof(dir,'validated-capabilities-2.34.0-zh-cn.json');
    this.restoreQuestionProof(dir,COMPANION_PROOF_FILE);
   }
   this.restorePatchConfig(state,components);
   return;
  }
  // Every current data directory was archived completely before ANY deletion.
  for (const name of NAMES) {
   this.assertAppStopped();
   const current=within(this.layout.data[name],this.layout.dataRoot);
   noLinks(current);
   const companionEntries=COMPANION_DATA[name]??[];
   const preserve=transaction.preserveCompanionInPlace===true&&companionEntries.length>0;
   const archivedData=path.join(transaction.archive,'data',name);
   const latestEntries=preserve?[]:companionEntries.filter(entry=>fs.existsSync(path.join(archivedData,entry)));
   if(fs.existsSync(current)){
    if(!preserve)fs.rmSync(current,{recursive:true,force:true});
    else for(const entry of fs.readdirSync(current)){
     if(companionEntries.includes(entry.toLowerCase()))continue;
     const target=within(path.join(current,entry),current);
     noLinks(target);
     fs.rmSync(target,{recursive:true,force:true});
    }
   }
   if(!state.data[name]&&!latestEntries.length){
    if(preserve&&fs.existsSync(current)&&!fs.readdirSync(current).length)fs.rmdirSync(current);
    continue;
   }
   this.host.privateDirectory(current);
   if(state.data[name]){
    const backup=path.join(dir,'data',name);
    for(const entry of fs.readdirSync(backup)){
     if(!companionEntries.includes(entry.toLowerCase()))copyTree(path.join(backup,entry),path.join(current,entry));
    }
   }
   for(const entry of latestEntries)copyTree(path.join(archivedData,entry),path.join(current,entry));
  }
  this.assertAppStopped();this.host.restoreRegistry(path.join(dir,'registry.json'));const current=strict(path.join(this.layout.config,'config.json'),{});atomic(path.join(this.layout.config,'config.json'),restoreOwn(current,state.entries));
 }
 async rollback(){return this.exclusive(()=>{if(this.active())throw Error('unfinished-upgrade-recovery-required');const last=strict(path.join(this.layout.backups,'last-install.json'),{});if(!last.backup)throw Error('no-coordinated-install-backup');const dir=within(last.backup,this.layout.backups),state=this.validateBackup(dir,last.stateHash);if(state.planId!==last.planId)throw Error('invalid-backup');if(read(path.join(dir,'transaction.json'),{}).phase==='rolled-back')return {restored:true,alreadyRestored:true,backup:dir};this.assertAppStopped();this.host.checkRegistryOwner();const transaction=this.begin('rollback',dir,state);const result=this.restoreTransaction(transaction);atomic(path.join(dir,'transaction.json'),{phase:'rolled-back',planId:state.planId,archive:result.archive});this.end();return {restored:true,backup:dir,archive:result.archive,newerDataArchived:true,restartRequired:true};});}
 async recover(){return this.exclusive(()=>{const transaction=this.active();if(!transaction)return {recovered:false,code:'no-active-transaction'};const {state,dir,archive}=this.restoreTransaction(transaction);if(transaction.kind==='install')this.restorePreviousPointer(state);atomic(path.join(dir,'transaction.json'),{phase:transaction.kind==='rollback'?'rolled-back':'recovered-after-interruption',planId:state.planId,archive});this.end();return {recovered:true,backup:dir,archive,previousCompatibleStateRestored:true,restartRequired:true};});}
}
function defaultLayout(){const home=os.homedir(),plugins=path.resolve(__dirname,'../../plugins'),dataRoot=path.join(home,'.gemini/antigravity/sidecar_data');return {config:path.join(home,'.gemini/config'),dataRoot,data:{'gemini-desktop-pet':path.join(dataRoot,'gemini-desktop-pet/companion/data'),'antigravity-bridge':path.join(dataRoot,'antigravity-bridge/bridge/data'),'local-conversation-links':path.join(dataRoot,'local-conversation-links/broker/data')},backups:path.join(home,'Documents/Codex/tools/gemini-pet-upgrades/backups'),runtime:path.join(home,'Documents/Codex/tools/gemini-pet-electron/0.3.0'),sources:Object.fromEntries(NAMES.map(name=>[name,path.join(plugins,name)]))};}
module.exports={Coordinator,defaultLayout,NAMES,SIDECARS,GATES,read,atomic,within,noLinks,inventory,digest,stageFiles,ownEntries,restoreOwn,componentVersion};
