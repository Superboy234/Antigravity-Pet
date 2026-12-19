import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_GLASS_PRESET,DEFAULT_GLASS_TRANSPARENCY,GLASS_PRESETS,clampGlassTransparency,glassBlurSigma,glassShape,glassTintAlpha,isGlassPresetId,resolveGlassPreset,supportsDcomp,supportsGlass} from '../glass';

test('Acrylic respects OS and accessibility preferences',()=>{
 assert.equal(supportsGlass('win32','10.0.22621',false,false),true);
 for(const platform of ['darwin','win32']){
  assert.equal(supportsGlass(platform,'10.0.22000',false,false),false);
  assert.equal(supportsGlass(platform,'10.0.26300',true,false),false);
  assert.equal(supportsGlass(platform,'10.0.26300',false,true),false);
 }
 assert.equal(supportsGlass('linux','10.0.26300',false,false),false);
});
test('DirectComposition blur requires Win11 >=22000 and respects accessibility and disable switch',()=>{
 assert.equal(supportsDcomp('win32','10.0.22000',false,false,false),true);
 assert.equal(supportsDcomp('win32','10.0.26300',false,false,false),true);
 assert.equal(supportsDcomp('win32','10.0.19045',false,false,false),false);
 assert.equal(supportsDcomp('win32','10.0.26300',true,false,false),false);
 assert.equal(supportsDcomp('win32','10.0.26300',false,true,false),false);
 assert.equal(supportsDcomp('win32','10.0.26300',false,false,true),false);
 assert.equal(supportsDcomp('darwin','10.0.26300',false,false,false),false);
 assert.equal(supportsDcomp('linux','10.0.26300',false,false,false),false);
});
test('only clipped card interiors get a backdrop, including at fractional DPI',()=>{
 const pet={x:0,y:0,width:200,height:100};
 assert.deepEqual(glassShape([pet],400,600),[]);
 const rows=glassShape([pet,{x:10,y:110,width:300,height:112,radius:21,panes:[
  {x:10,y:102.5,width:300,height:56},{x:10,y:164.5,width:300,height:56}]}],290,210);
 const hit=(x:number,y:number)=>rows.some(r=>r.x<=x&&x<r.x+r.width&&r.y<=y&&y<r.y+r.height);
 assert.ok(hit(100,110)&&hit(200,209));
 assert.ok(!hit(10,110)&&!hit(100,160)&&!hit(200,210));
 assert.ok(rows.length<60&&rows.every(r=>r.width>0&&r.height>0&&r.y>=110&&r.x+r.width<=290));
});
test('glassShape supports large radii (28/32px) and 44px pill capsules with smooth tangent scanlines',()=>{
 const hit=(rows:ReturnType<typeof glassShape>,x:number,y:number)=>rows.some(r=>r.x<=x&&x<r.x+r.width&&r.y<=y&&y<r.y+r.height);
 const card28=glassShape(330,58,28);
 assert.ok(card28.length>0&&card28.length<55);
 assert.ok(!hit(card28,0,0)&&!hit(card28,5,5)&&!hit(card28,329,57));
 assert.ok(hit(card28,28,0)&&hit(card28,165,0)&&hit(card28,0,28)&&hit(card28,329,29));
 // Tangent rows near y=24..33 merge into a single full-width band without a 1px inward stairstep.
 const middle=card28.find(r=>r.x===0&&r.width===330);
 assert.ok(middle&&middle.height>=10);
 const card32=glassShape(330,64,32);
 assert.ok(!hit(card32,20,0)&&hit(card32,32,0)&&hit(card32,0,32));
 assert.equal(card32[0].x,card32.at(-1)!.x);
 assert.equal(card32[0].width,card32.at(-1)!.width);
 const pill22=glassShape(330,44,22);
 const pillMax=glassShape(330,44,9999);
 assert.deepEqual(pill22,pillMax);
 assert.ok(!hit(pill22,10,0)&&hit(pill22,22,0)&&hit(pill22,0,22));
 assert.deepEqual(glassShape(330,44,0),[{x:0,y:0,width:330,height:44}]);
 assert.deepEqual(glassShape(0,44,22),[]);
});
test('glassTransparency defaults to classic 35% (0.65 tint), supports 4 presets and clamps cleanly to 15..100',()=>{
 assert.equal(DEFAULT_GLASS_PRESET,'classic');
 assert.equal(DEFAULT_GLASS_TRANSPARENCY,35);
 assert.equal(GLASS_PRESETS.classic.transparency,35);
 assert.equal(GLASS_PRESETS.classic.sigma,12);
 assert.equal(GLASS_PRESETS.liquid.transparency,72);
 assert.equal(GLASS_PRESETS.liquid.sigma,7);
 assert.equal(GLASS_PRESETS.codex.transparency,84);
 assert.equal(GLASS_PRESETS.codex.sigma,5);
 assert.equal(GLASS_PRESETS.frosted.transparency,18);
 assert.equal(GLASS_PRESETS.frosted.sigma,16);
 assert.equal(isGlassPresetId('classic'),true);
 assert.equal(isGlassPresetId('liquid'),true);
 assert.equal(isGlassPresetId('codex'),true);
 assert.equal(isGlassPresetId('frosted'),true);
 assert.equal(isGlassPresetId('custom'),false);
 assert.equal(isGlassPresetId(null),false);
 assert.equal(resolveGlassPreset(35),'classic');
 assert.equal(resolveGlassPreset(72),'liquid');
 assert.equal(resolveGlassPreset(84),'codex');
 assert.equal(resolveGlassPreset(18),'frosted');
 assert.equal(resolveGlassPreset(60),'custom');
 assert.equal(glassBlurSigma('classic',35),12);
 assert.equal(glassBlurSigma('liquid',72),7);
 assert.equal(glassBlurSigma('codex',84),5);
 assert.equal(glassBlurSigma('frosted',18),16);
 assert.ok(glassBlurSigma('custom',60)>7&&glassBlurSigma('custom',60)<12);
 assert.equal(clampGlassTransparency(undefined),35);
 assert.equal(clampGlassTransparency(null),35);
 assert.equal(clampGlassTransparency(''),35);
 assert.equal(clampGlassTransparency(Number.NaN),35);
 assert.equal(clampGlassTransparency(0),15);
 assert.equal(clampGlassTransparency(14.4),15);
 assert.equal(clampGlassTransparency(120),100);
 assert.equal(clampGlassTransparency(83.6),84);
 assert.equal(clampGlassTransparency('72'),72);
 assert.equal(glassTintAlpha(35),0.65);
 assert.equal(glassTintAlpha(84),0.16);
 assert.equal(glassTintAlpha(100),0);
 assert.equal(glassTintAlpha(15),0.85);
 assert.equal(glassTintAlpha(50),0.5);
});
