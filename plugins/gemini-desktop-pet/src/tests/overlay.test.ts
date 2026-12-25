import test from 'node:test';
import assert from 'node:assert/strict';
import {activityCardHeight,cardWindowBounds,menuWindowBounds,clampOrigin,noticeRange,notificationWidth,overlayPlacement,overlayRow,petRect,physicalCard,questionCardHeight,scaleRect} from '../geometry';

test('bottom toolbar, permission and notification stack cleanly without squashing permission cards',()=>{
  assert.equal(activityCardHeight,56);
  const pet=petRect(600,780,180),area={x:0,y:-600,width:1600,height:1080};
  const height=questionCardHeight(3,true);
  const {toolbar,activityTop,activityHeight,noticeBottom}=overlayPlacement(pet,area,780,false,height);
  assert.equal(activityHeight,height);
  assert.ok(toolbar.y+toolbar.height<=pet.y);
  assert.ok(activityTop+activityHeight<=toolbar.y);
  assert.ok(noticeBottom<activityTop);
  // Expanding notifications must never squash a permission card.
  const expanded=overlayPlacement(pet,area,780,false,height,64);
  assert.equal(expanded.activityHeight,height);
  // A regular non-question card can still yield space when cramped.
  const tightArea={x:0,y:170,width:1600,height:400};
  const regular=overlayPlacement(pet,tightArea,780,false,activityCardHeight,84);
  assert.ok(regular.space.above>=84||regular.space.below>=84);
});
test('cards use Codex 330px proportion and stay inside both the window and display near either edge',()=>{
  for(const scale of [1,1.25,1.5,2]){
    assert.deepEqual(physicalCard(scale),{width:330,height:56});
    assert.equal(notificationWidth(1920,scale),330);
    assert.equal(notificationWidth(320,scale),288);
  }
  for(const x of [-1400,-10,0,240]){
    const area={x,y:0,width:1760,height:900};
    const {left,width}=overlayRow(area,600,300,330);
    assert.ok(left>=Math.max(x,0)+6);
    assert.ok(left+width<=Math.min(x+area.width,600)-6);
    assert.equal(width,330);
  }
});
test('the menu opens at the pointer and turns towards the side with room',()=>{
 const area={x:0,y:0,width:1700,height:1000},card={width:208,height:127};
 // The window is larger than the menu by its shadow, so the menu's own corner is what meets the pointer.
 const corner=(point:{x:number;y:number},workArea=area)=>{const b=menuWindowBounds(point,workArea,card);return {left:b.x+10,top:b.y+8,right:b.x+198,bottom:b.y+111};};
 assert.deepEqual(corner({x:500,y:400}),{left:500,top:400,right:688,bottom:503});
 const far=corner({x:1650,y:980});
 assert.deepEqual([far.right,far.bottom],[1650,980]);
 const edge=corner({x:1699,y:999});
 assert.deepEqual([edge.right,edge.bottom],[1692,992]);
 const left=corner({x:-1919,y:2},{x:-1920,y:0,width:1920,height:1040});
 assert.deepEqual([left.left,left.top],[-1912,8]);
});

test('cardWindowBounds hugs above pet, flips below near top edge, and falls back to safe side when tall',()=>{
  const area={x:0,y:0,width:1920,height:1040};
  // Default: floats snugly above pet.
  const above=cardWindowBounds({x:1600,y:760,width:140,height:160},area,{width:330,height:72});
  assert.ok(above.y+above.height<=760);
  assert.ok(above.x>=8&&above.x+above.width<=1912);
  // Near top edge: flips below pet with room for arc controls.
  const below=cardWindowBounds({x:900,y:20,width:140,height:160},area,{width:330,height:72});
  assert.ok(below.y>=20+160+44);
  assert.ok(below.y+below.height<=1032);
  // Short screen + tall card near top-right: snaps to safe left side instead of covering pet.
  const shortArea={x:-1920,y:0,width:1280,height:540};
  const side=cardWindowBounds({x:-800,y:40,width:140,height:160},shortArea,{width:330,height:360});
  assert.ok(side.x+side.width<=-800);
  assert.ok(side.x>=shortArea.x+8&&side.y>=8&&side.y+side.height<=532);
  assert.ok(!Object.is(side.x,-0)&&!Object.is(side.y,-0));
});
test('virtual list covers visible rows with bounded overscan, including after removal',()=>{
  for(const count of [0,1,5,500])for(const stride of [48,62,73.2,90]){
    const height=3*stride-6;
    for(const offset of [0,1,3.8*stride,230*stride,500*stride]){
      const {start,end}=noticeRange(count,offset,stride,height);
      const top=Math.max(0,Math.min(offset,count*stride-height));
      assert.ok(start>=0&&start<=Math.floor(top/stride));
      assert.ok(end>=Math.min(count,Math.ceil((top+height)/stride))&&end<=count);
      assert.ok(end-start<=8);
    }
  }
});
test('toolbar stays beneath feet over the Windows taskbar and hugs the real silhouette head only at physical display bottom',()=>{
  const pet=petRect(600,780,180);
  // Realistic character silhouette with ~20% transparent padding above head and 3% below feet.
  const silhouette={x:0.15,y:0.20,width:0.70,height:0.77};
  const visible=scaleRect(pet,silhouette);
  const workArea={x:0,y:0,width:1920,height:1032};
  const displayBounds={x:0,y:0,width:1920,height:1080};

  // Pet standing directly on top of the 48px Windows taskbar:
  const atTaskbarOrigin=clampOrigin({x:1600,y:9999},pet,workArea,false,silhouette);
  const workInWin={x:workArea.x-atTaskbarOrigin.x,y:workArea.y-atTaskbarOrigin.y,width:workArea.width,height:workArea.height};
  const displayInWin={x:displayBounds.x-atTaskbarOrigin.x,y:displayBounds.y-atTaskbarOrigin.y,width:displayBounds.width,height:displayBounds.height};
  const overTaskbar=overlayPlacement(pet,workInWin,780,false,0,0,false,{displayArea:displayInWin,silhouette});
  assert.equal(overTaskbar.toolbarSide,'below');
  assert.equal(overTaskbar.toolbar.y,Math.round(visible.y+visible.height+6));
  // Bottom of toolbar stays inside physical display with >= 6px margin.
  assert.ok(atTaskbarOrigin.y+overTaskbar.toolbar.y+overTaskbar.toolbar.height<=displayBounds.height-6);

  // Pet at the true physical bottom edge (e.g., auto-hidden taskbar where display.bounds === workArea):
  const atPhysicalBottom=overlayPlacement(pet,workInWin,780,false,0,0,false,{displayArea:workInWin,silhouette});
  assert.equal(atPhysicalBottom.toolbarSide,'above');
  // Must hug the real visible head (visible.y) within 6px, never floating 40px above!
  const gapAboveRealHead=visible.y-(atPhysicalBottom.toolbar.y+atPhysicalBottom.toolbar.height);
  assert.ok(gapAboveRealHead>=6&&gapAboveRealHead<=8,`expected 6..8px above real head, got ${gapAboveRealHead}px`);
});
