"""Separate clean authored sprites that spill across nominal grid boundaries.

Every nontransparent source pixel is assigned exactly once. Frames keep their
original lattice coordinates and share one padding; no per-frame recentering.
"""
import numpy as np
from PIL import Image
def split_sprites(image,columns=4,rows=3):
    pixels=np.array(image.convert('RGBA'));mask=pixels[:,:,3]>0;height,width=mask.shape
    parent=[];runs=[];previous=[]
    def new():parent.append(len(parent));return len(parent)-1
    def find(label):
        while parent[label]!=label:parent[label]=parent[parent[label]];label=parent[label]
        return label
    for y,line in enumerate(mask):
        edges=np.diff(np.r_[False,line,False].astype(np.int8));starts=np.flatnonzero(edges==1);ends=np.flatnonzero(edges==-1);current=[];cursor=0
        for left,right in zip(starts.tolist(),ends.tolist()):
            while cursor<len(previous) and previous[cursor][1]<left:cursor+=1
            labels=[];i=cursor
            while i<len(previous) and previous[i][0]<=right:labels.append(find(previous[i][2]));i+=1
            label=min(labels) if labels else new()
            for other in labels:parent[find(other)]=find(label)
            current.append((left,right,label));runs.append((y,left,right,label))
        previous=current
    components={}
    for y,left,right,label in runs:
        root=find(label);c=components.setdefault(root,{'area':0,'bounds':[left,y,right,y+1],'sx':0,'sy':0});length=right-left;c['area']+=length;c['sx']+=(left+right-1)*length/2;c['sy']+=y*length;b=c['bounds'];b[0]=min(b[0],left);b[1]=min(b[1],y);b[2]=max(b[2],right);b[3]=max(b[3],y+1)
    count=columns*rows;mains=sorted(components,key=lambda k:components[k]['area'],reverse=True)[:count]
    if len(mains)!=count or min(components[k]['area'] for k in mains)<1000:raise ValueError('missing or touching authored sprites')
    assigned={};main_by_frame={}
    for root in mains:
        c=components[root];column=min(columns-1,max(0,int(c['sx']/c['area']/width*columns)));row=min(rows-1,max(0,int(c['sy']/c['area']/height*rows)));index=row*columns+column
        if index in main_by_frame:raise ValueError('multiple main sprites in one grid slot; manual review required')
        main_by_frame[index]=root;assigned[root]=index
    def distance(a,b):
        dx=max(a[0]-b[2],b[0]-a[2],0);dy=max(a[1]-b[3],b[1]-a[3],0)
        return dx*dx+dy*dy
    for root,c in components.items():
        if root not in assigned:assigned[root]=min(main_by_frame,key=lambda i:distance(c['bounds'],components[main_by_frame[i]]['bounds']))
    owner=np.full(mask.shape,-1,dtype=np.int16)
    for y,left,right,label in runs:owner[y,left:right]=assigned[find(label)]
    assert int((owner>=0).sum())==int(mask.sum())
    origins=[(round(i%columns*width/columns),round(i//columns*height/rows)) for i in range(count)];cell_w=round(width/columns);cell_h=round(height/rows)
    extent=0;coords=[]
    for i,(ox,oy) in enumerate(origins):
        yy,xx=np.nonzero(owner==i);coords.append((yy,xx));extent=max(extent,ox-int(xx.min()),oy-int(yy.min()),int(xx.max())-ox-cell_w+1,int(yy.max())-oy-cell_h+1)
    pad=max(32,extent+4);frames=[];bounds=[]
    for i,((oy_pixels,ox_pixels),(ox,oy)) in enumerate(zip(coords,origins)):
        canvas=np.zeros((cell_h+pad*2,cell_w+pad*2,4),dtype=np.uint8);canvas[oy_pixels-oy+pad,ox_pixels-ox+pad]=pixels[oy_pixels,ox_pixels];frame=Image.fromarray(canvas);frames.append(frame);bounds.append(frame.getchannel('A').getbbox())
    return frames,{'method':'8-connected regions assigned to twelve main sprites; original lattice coordinates','sharedSourcePadding':pad,'components':len(components),'sourceForegroundPixels':int(mask.sum()),'assignedPixels':int((owner>=0).sum()),'pixelsAssignedExactlyOnce':True,'frameBounds':bounds}
