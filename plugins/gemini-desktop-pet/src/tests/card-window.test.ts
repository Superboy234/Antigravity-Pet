import assert from 'node:assert/strict';
import test from 'node:test';
import {CardWindow} from '../card-window';
import {cardWindowBounds,menuWindowBounds} from '../geometry';

const area={x:0,y:0,width:1920,height:1040},anchor={x:900,y:600,width:100,height:150};
const content={visible:true,width:300,height:60,radius:20};
/** Records every call that changes the window or its glass, in order. */
function setup(extra=0){
 const log:string[]=[],host={allowed:true,anchor:{...anchor}};
 let bounds={x:0,y:0,width:330,height:56},visible=false,focused=false;
 const win:any={isDestroyed:()=>false,isVisible:()=>visible,isFocused:()=>focused,
  getBounds:()=>({...bounds,width:bounds.width+extra,height:bounds.height+extra}),
  setBounds:(b:typeof bounds)=>{bounds={...b};log.push('bounds');},setPosition:(x:number,y:number)=>{bounds={...bounds,x,y};log.push('position');},
  show:()=>{visible=true;log.push('show');},showInactive:()=>{visible=true;log.push('showInactive');},hide:()=>{visible=focused=false;log.push('hide');},
  setFocusable:(on:boolean)=>log.push('focusable:'+on),focus:()=>{focused=true;log.push('focus');},blur:()=>{focused=false;log.push('blur');},
  moveTop:()=>log.push('top'),setSkipTaskbar(){},setAlwaysOnTop(){}};
 const cards=new CardWindow({allowed:()=>host.allowed,pet:()=>({anchor:host.anchor,workArea:area,controlsOnly:false}),workArea:()=>area,
  glass:{hide:()=>log.push('glass:hide'),sync:()=>log.push('glass:sync'),move:()=>log.push('glass:move')}});
 cards.win=win;
 return {cards,host,win,take:()=>log.splice(0)};
}

test('cards show without focus next to the pet, and hide when they may not',()=>{
 const {cards,host,win,take}=setup();
 cards.sync();assert.deepEqual(take(),['glass:hide']);
 cards.setLayout(content);cards.sync();
 assert.deepEqual(take(),['bounds','focusable:false','showInactive','glass:sync']);
 assert.deepEqual(win.getBounds(),cardWindowBounds(anchor,area,content));
 cards.sync();assert.deepEqual(take(),['focusable:false','glass:sync']);
 host.allowed=false;cards.sync();assert.deepEqual(take(),['glass:hide','hide']);
});

test('a fast move only repositions, unless the size has to change',()=>{
 const {cards,host,take}=setup(1);
 cards.setLayout(content);cards.sync();take();
 host.anchor.x+=20;cards.sync(true);assert.deepEqual(take(),['position','glass:move']);
 cards.sync(true);assert.deepEqual(take(),['glass:move']);
 cards.setLayout({...content,height:90});cards.sync(true);
 assert.deepEqual(take(),['bounds','focusable:false','glass:sync']);
});

test('one reported pixel more than asked is the same size, two are not',()=>{
 const {cards}=setup(1);
 cards.setLayout(content);cards.sync();
 const next=cards.nextBounds(),at=(by:number)=>({...next,width:next.width+by,height:next.height+by});
 assert.equal(cards.sizeMatches(next,at(1)),true);assert.equal(cards.sizeMatches(next,at(2)),true);
 assert.equal(cards.sizeMatches(next,at(3)),false);
 assert.equal(cards.sizeMatches({...next,height:next.height+5},at(1)),false);
});

test('the menu waits for its own content, opens at its point with focus and gives it back',()=>{
 const {cards,win,take}=setup(),point={x:400,y:300},menu={...content,width:208,height:127,menu:true};
 cards.setLayout(content);cards.sync();take();
 cards.setMenu(point);
 assert.equal(cards.menuOpen,true);assert.ok(cards.menuOpenedAt>0);
 assert.deepEqual(take(),['glass:hide','focusable:false','hide']);
 cards.sync();assert.deepEqual(take(),['glass:hide']);
 cards.setLayout(menu);cards.sync();
 assert.deepEqual(take(),['bounds','focusable:true','show','top','focus','glass:sync']);
 assert.deepEqual(win.getBounds(),menuWindowBounds(point,area,menu));
 cards.setMenu({x:1,y:1});assert.deepEqual(take(),[]);
 cards.setMenu(undefined);
 assert.equal(cards.menuOpen,false);assert.equal(cards.menuOpenedAt,0);
 assert.deepEqual(take(),['glass:hide','hide','focusable:false']);
});

test('the menu already counts as just opened when hiding the card takes focus from its input',()=>{
 const {cards,win}=setup(),before=Date.now(),hide=win.hide;let opened=0;
 cards.setLayout(content);cards.focusRequested=true;cards.sync();
 win.hide=()=>{opened=cards.menuOpenedAt;hide();};
 cards.setMenu({x:400,y:300});
 assert.ok(opened>=before);
});

test('an input takes focus only while the card is shown, and an open menu keeps it',()=>{
 const {cards,take}=setup();
 cards.requestFocus(true,false);assert.deepEqual(take(),[]);
 cards.setLayout(content);cards.sync();
 assert.deepEqual(take(),['bounds','focusable:true','show','top','focus','glass:sync']);
 cards.requestFocus(false,false);assert.deepEqual(take(),['focusable:false','blur']);
 cards.requestFocus(true,true);assert.deepEqual(take(),[]);
 cards.setMenu({x:400,y:300});take();
 cards.requestFocus(false,false);assert.deepEqual(take(),[]);
});

test('reported layouts are limited, and an empty one counts as hidden',()=>{
 const {cards}=setup(),hidden={visible:false,width:0,height:0,radius:0,menu:false};
 cards.setLayout({visible:true,width:9999,height:59.2,radius:-3,menu:'yes'});
 assert.deepEqual(cards.layout,{visible:true,width:600,height:60,radius:0,menu:false});
 for(const p of [undefined,{},{...content,visible:'true'},{...content,width:0},{...content,height:NaN}]){cards.setLayout(p);assert.deepEqual(cards.layout,hidden);}
});
