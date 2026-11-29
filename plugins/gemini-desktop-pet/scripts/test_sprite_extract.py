"""Geometry fixtures only; these are not character artwork."""
import unittest
import numpy as np
from PIL import Image,ImageDraw
from sprite_extract import split_sprites
class ExtractTests(unittest.TestCase):
    def test_spilling_sprite_stays_with_its_frame_without_recentring(self):
        image=Image.new('RGBA',(600,600));draw=ImageDraw.Draw(image);colors=[]
        for i in range(12):
            row,col=divmod(i,4);left=col*150+(25 if col!=1 else -10);color=(i*19,80,150,255);colors.append(color)
            draw.ellipse((left,row*200+25,left+100,row*200+165),fill=color)
        frames,report=split_sprites(image);self.assertTrue(report['pixelsAssignedExactlyOnce']);self.assertEqual(report['sourceForegroundPixels'],report['assignedPixels'])
        count=0
        for i,frame in enumerate(frames):
            pixels=np.array(frame);visible=pixels[pixels[:,:,3]>0];self.assertTrue(np.all(visible==colors[i]));count+=len(visible)
        self.assertEqual(count,int((np.array(image)[:,:,3]>0).sum()))
        self.assertLess(frames[1].getbbox()[0],frames[0].getbbox()[0])
    def test_missing_or_touching_main_sprites_require_manual_review(self):
        image=Image.new('RGBA',(600,600),(100,60,180,255))
        with self.assertRaises(ValueError):split_sprites(image)
if __name__=='__main__':unittest.main()
