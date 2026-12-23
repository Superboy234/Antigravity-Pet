import test from 'node:test';import assert from 'node:assert/strict';
import {initial,apply,preferred,notificationIds,acknowledge,migrate,PetEvent} from '../core';
import {DragController,clampOrigin,miniCompactHeight,miniComposerChromeHeight,miniDraftMinHeight,notificationSide,notificationWidth,overlayPlacement,physicalCard,framePlacement,scaleRect} from '../geometry';
import {ForegroundTracker} from '../foreground';
const a='57e2d580-df43-4eda-b90f-a05b06594033',b='9c65da71-b4c2-4ef0-961a-b5a3c853a725';let seq=0;
const event=(p:Partial<PetEvent>={}):PetEvent=>({version:1,id:String(++seq),cid:a,at:1000+seq,event:'PreInvocation',source:'hook',...p});
test('completed unread notification never preempts working task; urgent resumes original target',()=>{
 const s=initial();apply(s,event());apply(s,event({cid:b}));apply(s,event({cid:b,event:'Stop',fullyIdle:true}));assert.equal(preferred(s)?.cid,a);assert.equal(s.notices.length,1);
 apply(s,event({cid:b,event:'PreToolUse',tool:'request_user_input'}));assert.equal(preferred(s)?.cid,b);apply(s,event({cid:b,event:'PostToolUse'}));assert.equal(preferred(s)?.cid,a);assert.equal(s.trackedCid,a);
});
test('navigation only clears captured notice IDs; later completion remains unread',()=>{
 const s=initial();apply(s,event({event:'PreToolUse',tool:'request_user_input'}));const ids=notificationIds(s,a);apply(s,event({event:'PostToolUse'}));apply(s,event({event:'Stop',fullyIdle:true}));acknowledge(s,a,ids);assert.equal(s.notices.length,1);assert.equal(s.notices[0].kind,'done');assert.equal(s.conversations[a].unread,true);
});
test('handled urgent notice returns to tracked work even before lifecycle resumes',()=>{
 const s=initial();apply(s,event());apply(s,event({cid:b,event:'PreToolUse',tool:'request_user_input'}));assert.equal(preferred(s)?.cid,b);acknowledge(s,b,notificationIds(s,b));assert.equal(preferred(s)?.cid,a);apply(s,event({cid:b,event:'PublicProgress',source:'public-transcript',public:'仍在等候'}));assert.equal(preferred(s)?.cid,a);
});
test('confirmed foreground suppresses notification without suppressing activity',()=>{
 const s=initial();apply(s,event({event:'Stop',fullyIdle:true}),a);assert.equal(s.notices.length,0);assert.equal(s.conversations[a].state,'done');
});
test('a stale or reordered foreground observation cannot suppress a new notice',()=>{
 const view=new ForegroundTracker(),s=initial();
 const sample=(cid:string,observedAt:number,foreground=true)=>({ok:true,cid,observedAt,foreground});
 assert.equal(view.accept(sample(a,1000),4500),undefined);
 apply(s,event({cid:a,at:4500,event:'Stop',fullyIdle:true}),view.current(4500));
 assert.equal(s.notices.length,1);
 assert.deepEqual(view.accept(sample(b,4550),4600),{cid:b,at:4550});
 assert.equal(view.accept(sample(a,4500),4650),undefined);
 assert.equal(view.accept(sample(a,4700),4650),undefined);
 assert.equal(view.current(4650),b);
 apply(s,event({cid:b,at:4650,event:'Stop',fullyIdle:true}),view.current(4650));
 assert.equal(s.conversations[b].state,'done');
 assert.equal(s.notices.length,1);
 view.accept(sample(b,4700,false),4700);
 assert.equal(view.current(4700),undefined);
 assert.equal(view.confirmedAt(4700),4700);
 view.accept({observedAt:4750,ok:true},4750);
 assert.equal(view.confirmedAt(4750),undefined);
 view.accept(sample(a,4800),4800);
 assert.equal(view.current(8299),a);
 assert.equal(view.current(8300),undefined);
 view.reset();
 assert.equal(view.current(4800),undefined);
});
test('samples delivered up to a second late leave no gap, and the view still expires when they stop',()=>{
 const view=new ForegroundTracker();
 for(let at=10000;at<=30000;at+=2500){
  if(at>10000)assert.equal(view.current(at+999),a);
  view.accept({ok:true,foreground:true,cid:a,observedAt:at},at+1000);assert.equal(view.current(at+1000),a);
 }
 assert.equal(view.current(33500),undefined);
});
test('tracking stays on one task until it ends or is excluded, and an uncertain one yields the front to running work',()=>{
 const s=initial(),c='3f0c35b1-3f57-4a0a-8f6e-0a4f0f6f7a11';
 apply(s,event());apply(s,event({cid:b}));assert.equal(s.trackedCid,a);
 apply(s,event({event:'Stop',fullyIdle:true}));
 for(let i=0;i<3;i++)for(const cid of [b,c]){apply(s,event({cid,event:'PostToolUse'}));assert.equal(preferred(s)?.cid,b);}
 apply(s,event({cid:b,event:'PreToolUse',tool:'ask_user'}));apply(s,event({cid:c,event:'PostToolUse'}));assert.equal(s.trackedCid,b);
 apply(s,event({cid:b,event:'Stop',fullyIdle:true}));apply(s,event({cid:c,event:'PostToolUse'}));assert.equal(preferred(s)?.cid,c);
 s.conversations[c].state='unknown';apply(s,event({cid:a}));assert.equal(preferred(s)?.cid,a);assert.equal(s.trackedCid,c);
 s.settings.excluded=[c];apply(s,event({cid:b}));assert.equal(s.trackedCid,b);assert.equal(preferred(s)?.cid,b);
});
test('global and event notification controls never cancel or hide work',()=>{
 const s=initial();s.settings.notifications=false;apply(s,event({event:'Stop',fullyIdle:true}));assert.equal(s.notices.length,0);assert.equal(s.conversations[a].state,'done');
});
test('newer UI observation cannot resurrect terminal official state',()=>{
 const s=initial();apply(s,event({at:10,event:'Stop',fullyIdle:true}));assert.equal(apply(s,event({at:20,event:'VisibleState',source:'visible-ui',public:'waiting'})),false);assert.equal(s.conversations[a].state,'done');
 apply(s,event({at:30}));
 apply(s,event({at:40,event:'VisibleState',source:'visible-ui',public:'waiting'}));
 assert.equal(apply(s,event({at:41,event:'VisibleState',source:'visible-ui',public:'wait-cleared'})),true);
 assert.equal(s.conversations[a].state,'unknown');
 assert.deepEqual(s.notices.map(n=>n.kind),['done','waiting']);
});
test('public progress does not reorder official lifecycle or complete a task',()=>{
 const s=initial();apply(s,event({at:100}));apply(s,event({at:300,event:'PublicProgress',source:'public-transcript',public:'公開進度'}));apply(s,event({at:200,event:'PreToolUse',tool:'read_file'}));assert.equal(s.conversations[a].state,'working');assert.equal(s.conversations[a].answer,'公開進度');assert.equal(s.notices.length,0);
});
test('migration discards old drafts; restarted work unknown; newer schema refused',()=>{
 const old=initial();apply(old,event());old.conversations[a].draft='私人草稿';const result=migrate(old);assert.equal(result.conversations[a].draft,'');assert.equal(result.conversations[a].state,'unknown');assert.throws(()=>migrate({schemaVersion:4}));
});
test('v2 migration preserves confirmed unread notices and explicit font without duplicating either',()=>{
 const old={schemaVersion:2,settings:{font:'Fixture Font',fontOverride:true},conversations:{
  [a]:{state:'waiting',unread:true,at:1794070000,dismissedAt:0,title:'Legacy wait',caption:'Waiting',draft:'old draft'},
  [b]:{state:'done',unread:true,at:1794060000000,dismissedAt:1794060000},
 }};
 const result=migrate(old);
 assert.equal(result.settings.font,'Fixture Font');
 assert.equal(result.conversations[a].draft,'');
 assert.equal(result.conversations[a].state,'unknown');
 assert.equal(result.conversations[b].unread,false);
 assert.deepEqual(result.notices,[{id:`legacy:${a}:1794070000000`,cid:a,kind:'waiting',at:1794070000000,title:'Legacy wait',caption:'Waiting'}]);
 assert.deepEqual(migrate(result).notices,result.notices);
});
test('top-left grab uses fixed origin and no movement until threshold',()=>{
 const d=new DragController(),p={x:200,y:200,width:180,height:180},area={x:0,y:0,width:1200,height:800};d.arm({x:410,y:410},{x:200,y:200});assert.equal(d.move({x:412,y:411},p,area),undefined);assert.deepEqual(d.move({x:430,y:450},p,area),{x:220,y:240});assert.deepEqual(d.move({x:430,y:450},p,area),{x:220,y:240});assert.deepEqual(d.finish(true),{moved:true,click:false});assert.equal(d.move({x:600,y:600},p,area),undefined);
});
test('the character reaches the work area edge independently of the toolbar',()=>{
 const p={x:210,y:300,width:180,height:180},area={x:-1920,y:-200,width:1920,height:1040};
 const bottom=clampOrigin({x:-9999,y:9999},p,area);
 assert.deepEqual(bottom,{x:-2130,y:360});
 const bottomPlacement=overlayPlacement(p,{...area,x:area.x-bottom.x,y:area.y-bottom.y},780,false);
 assert.equal(bottom.y+p.y+p.height,area.y+area.height);
 assert.ok(bottomPlacement.toolbar.y+bottomPlacement.toolbar.height<=p.y);
 assert.equal(notificationSide(bottomPlacement,84,1),'above');
 const x=clampOrigin({x:9999,y:-9999},p,area);assert.ok(x.x+p.x+p.width<=0);assert.ok(x.y+p.y>=-200);
 const silhouette={x:.175,y:.125,width:.65,height:.85};
 const visible=scaleRect(p,silhouette);
 const topLeft=clampOrigin({x:-9999,y:-9999},p,area,false,silhouette);
 const bottomRight=clampOrigin({x:9999,y:9999},p,area,false,silhouette);
 assert.ok(topLeft.x+p.x<area.x&&topLeft.y+p.y<area.y);
 const gaps=[topLeft.x+visible.x-area.x,topLeft.y+visible.y-area.y,
  area.x+area.width-bottomRight.x-visible.x-visible.width,area.y+area.height-bottomRight.y-visible.y-visible.height];
 assert.ok(gaps.every(gap=>gap>=0&&gap<1));
 const primary={x:0,y:0,width:1920,height:1080};
 assert.deepEqual(clampOrigin({x:-0.25,y:-0.25},p,primary),{x:0,y:0});
 const drag=new DragController();
 drag.arm({x:410,y:504},{x:100,y:0});
 const origin=drag.move({x:-1000,y:-1000},p,primary,true)!;
 const placement=overlayPlacement(p,{...primary,x:-origin.x,y:-origin.y},780,true);
 assert.equal(origin.x+placement.toolbar.x,0);
 assert.equal(origin.y+placement.toolbar.y,0);
 assert.ok(placement.space.below>placement.space.above);
 const lowerHalf=overlayPlacement(p,{...primary,y:-450},780,false);
 assert.ok(lowerHalf.space.above>lowerHalf.space.below);
 assert.equal(notificationSide(lowerHalf,84,1),'below');
 assert.equal(notificationSide(lowerHalf,84,2),'above');
 assert.equal(notificationSide(lowerHalf,84,1,'above'),'above');
 const lastSpaceAbove=overlayPlacement(p,{...primary,y:170},780,false);
 const firstShortAbove=overlayPlacement(p,{...primary,y:171},780,false);
 assert.equal(lastSpaceAbove.space.above,90);
 assert.equal(notificationSide(lastSpaceAbove,84,1,'above'),'above');
 assert.equal(notificationSide(firstShortAbove,84,1,'above'),'below');
});
test('capture loss and menu cancellation cannot become a click on a late release',()=>{
 const d=new DragController(),point={x:5,y:5},origin={x:0,y:0};
 d.arm(point,origin);assert.deepEqual(d.finish(),{moved:false,click:false});assert.equal(d.armed,false);
 assert.equal(d.move({x:100,y:100},{...origin,width:180,height:180},{...origin,width:1000,height:800}),undefined);
 assert.deepEqual(d.finish(true),{moved:false,click:false});
 d.arm(point,origin);assert.deepEqual(d.finish(true),{moved:false,click:true});
});
test('Codex card and mini capsule geometry stay DIP-consistent across DPI and crop sizes do not rescale the character',()=>{
 for(const scale of [1,1.25,1.5,2]){
  const card=physicalCard(scale);
  assert.equal(card.width,330);assert.equal(card.height,56);
  assert.equal(notificationWidth(1920,scale),330);
  assert.equal(notificationWidth(300,scale),268);
 }
 assert.equal(miniCompactHeight,40);
 assert.equal(miniDraftMinHeight+miniComposerChromeHeight,40);
 const c={cellWidth:200,cellHeight:200,anchor:[.5,1] as [number,number]},one=framePlacement(c,[0,0,150,180],180),two=framePlacement(c,[0,0,180,200],180);assert.equal(one.x,two.x);assert.equal(one.y,two.y);assert.equal(one.width/150,two.width/180);
});
test('activity card reserves room separately from notices and flips at the screen edge',()=>{
 const pet={x:230,y:300,width:140,height:140};
 const room={x:0,y:0,width:600,height:780};
 const below=overlayPlacement(pet,room,780,false,90);
 assert.ok(below.activityTop>=below.toolbar.y+below.toolbar.height);
 assert.ok(below.noticeTop>=below.activityTop+below.activityHeight);
 const above=overlayPlacement(pet,{...room,height:500},780,false,90);
 assert.ok(above.activityTop+above.activityHeight<=pet.y);
 assert.ok(above.noticeBottom<above.activityTop);
});
