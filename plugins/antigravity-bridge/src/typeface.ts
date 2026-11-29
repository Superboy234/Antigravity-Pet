import {open} from 'node:fs/promises';
import path from 'node:path';
import {DESKTOP_TYPEFACES,type DesktopTypeface} from './protocol';

export async function readDesktopTypeface():Promise<DesktopTypeface|undefined>{
 const appData=process.env.APPDATA;
 if(process.platform!=='win32'||!appData||!path.isAbsolute(appData))return;
 const file=await open(path.join(appData,'Antigravity','app_storage.json'),'r');
 try{
  const stat=await file.stat();
  if(!stat.isFile()||stat.size>1024*1024)return;
  const bytes=Buffer.alloc(stat.size+1);
  const {bytesRead}=await file.read(bytes,0,bytes.length,0);
  if(bytesRead!==stat.size)return;
  const storage=JSON.parse(bytes.subarray(0,bytesRead).toString('utf8'));
  return DESKTOP_TYPEFACES.find(value=>value===storage?.['jetski.typeface']);
 }finally{await file.close();}
}
