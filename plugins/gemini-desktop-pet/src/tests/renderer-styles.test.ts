import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const css=(name:string)=>fs.readFileSync(path.resolve(__dirname,'../../ui',name),'utf8').replace(/\r\n/g,'\n').replace(/\/\*[\s\S]*?\*\//g,'');
/** Bodies of the rules whose selector list contains the text. */
function rules(source:string,selector:string){
  return [...source.matchAll(/([^{};]+)\{([^{}]*)\}/g)].filter(m=>m[1].includes(selector)).map(m=>m[2]);
}
function block(source:string,header:string){
  const start=source.indexOf(header);
  assert.ok(start>=0,header);
  let depth=0;
  for(let i=source.indexOf('{',start);i<source.length;i++){
    if(source[i]==='{')depth++;
    if(source[i]==='}'&&--depth===0)return source.slice(source.indexOf('{',start)+1,i);
  }
  throw Error('unbalanced css');
}
const overlay=css('overlay.css'),style=css('style.css');

test('the shimmer pauses in a hidden card window and is replaced by plain text in forced colors',()=>{
  const paused=rules(overlay,':root[data-window-hidden] .activity-card');
  assert.equal(paused.length,1);
  assert.match(paused[0],/animation-play-state: paused/);
  const forced=rules(block(overlay,'@media (forced-colors: active)'),'.card-copy').join();
  assert.match(forced,/-webkit-text-fill-color: currentColor/);
  assert.match(forced,/animation: none/);
});

test('notice rows are promoted only while swiping or leaving and skip offscreen rendering',()=>{
  const rows=rules(overlay,'.notice-row.card');
  const promoted=[...overlay.matchAll(/([^{};]+)\{([^{}]*)\}/g)].filter(m=>m[1].includes('.notice-row.card')&&m[2].includes('will-change: transform'));
  assert.ok(promoted.length===1&&promoted[0][1].includes('[data-swiping="true"]')&&promoted[0][1].includes('[data-dismissing="true"]'));
  assert.ok(rows.some(body=>/content-visibility: auto/.test(body)&&/contain-intrinsic-size: auto 32px/.test(body)));
});

test('keyboard focus rings are unlayered, and the menu ring waits for real key use',()=>{
  const unlayered=style.slice(style.lastIndexOf(':root[data-material="acrylic"] :is(.codex-glass'));
  assert.match(rules(unlayered,'.glass-preset-btn')[0],/outline: 2px solid/);
  const menu=rules(unlayered,'.context-menu');
  assert.equal(menu.length,2);
  assert.ok(unlayered.includes(':root[data-keyboard] .context-menu'));
  assert.match(rules(block(unlayered,'@media (forced-colors: active)'),'.context-menu')[0],/outline: 2px solid Highlight/);
});

test('the particle region box covers the burst travel around the click point',()=>{
  const box=rules(style,'.pet-particle-region')[0];
  assert.match(box,/width: 60px/);
  assert.match(box,/margin: -30px 0 0 -30px/);
  assert.match(box,/pointer-events: none/);
});
