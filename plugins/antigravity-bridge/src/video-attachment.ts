import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import type {VideoBytes} from './context';
import {TOTAL_MEDIA_LIMIT,VIDEO_ATTACHMENT_TYPES} from './media';

const exec=promisify(execFile);
const THUMBNAIL_LIMIT=10240;

function executable(file:string|undefined):file is string{
 if(!file||!path.isAbsolute(file)||path.extname(file).toLowerCase()!=='.exe')return false;
 try{return fs.statSync(file).isFile();}catch{return false;}
}
export interface VideoRuntime {path:string;sha256:string;}
export type VideoRuntimes=Record<'ffmpeg'|'ffprobe',VideoRuntime>;
export function videoTools(pinned?:VideoRuntimes){
 if(pinned){
  const {ffmpeg,ffprobe}=pinned;
  if(![ffmpeg,ffprobe].every(row=>row&&executable(row.path)&&typeof row.sha256==='string'&&/^[0-9a-f]{64}$/.test(row.sha256)))return;
  return {ffmpeg:ffmpeg.path,ffprobe:ffprobe.path};
 }
 const ffmpeg=process.env.AGY_BRIDGE_FFMPEG;
 const ffprobe=process.env.AGY_BRIDGE_FFPROBE;
 return executable(ffmpeg)&&executable(ffprobe)?{ffmpeg,ffprobe}:undefined;
}

const checked=new Map<string,{stamp:string;sha256:string}>();
async function checkPinnedRuntime(row:VideoRuntime){
 const info=await fs.promises.stat(row.path);
 const stamp=[info.dev,info.ino,info.size,info.mtimeMs,info.ctimeMs].join(':');
 const prior=checked.get(row.path);
 if(prior?.stamp===stamp&&prior.sha256===row.sha256)return;
 const hash=createHash('sha256');
 for await(const bytes of fs.createReadStream(row.path))hash.update(bytes);
 if(hash.digest('hex')!==row.sha256)throw Error('video-runtime-changed');
 if(checked.size>=8)checked.clear();
 checked.set(row.path,{stamp,sha256:row.sha256});
}

export async function prepareVideoAttachment(bytes:Buffer,extension:string,pinned?:VideoRuntimes):Promise<VideoBytes>{
 const tools=videoTools(pinned);
 const mime=VIDEO_ATTACHMENT_TYPES.get(extension);
 if(!tools||!mime)throw Error('video-attachment-unavailable');
 if(pinned)await Promise.all(Object.values(pinned).map(checkPinnedRuntime));
 const scratch=await fs.promises.mkdtemp(path.join(os.tmpdir(),'agy-clip-'));
 const original=path.join(scratch,'input.'+extension), padded=path.join(scratch,'padded.webm');
 const options={windowsHide:true,timeout:6000};
 const format=extension==='mp4'?'mov':'matroska';
 try{
  await fs.promises.writeFile(original,bytes,{flag:'wx',mode:0o600});
  const input=['-protocol_whitelist','file','-f',format,'-i',original];
  const probe=await exec(tools.ffprobe,['-v','error',...input,'-select_streams','v:0',
   '-show_entries','stream=index:format=duration','-of','json'],{...options,maxBuffer:4096});
  const info=JSON.parse(probe.stdout);
  const duration=Number(info?.format?.duration);
  if(!info?.streams?.length||!Number.isFinite(duration)||duration<=0)throw Error('invalid-video-attachment');
  let clip=bytes, mimeType=mime, durationSeconds=duration;
  if(duration<1){
   await exec(tools.ffmpeg,['-nostdin','-v','error',...input,'-map','0:v:0','-an',
    '-vf','fps=30,tpad=stop_mode=clone:stop_duration=1','-t','1','-c:v','libvpx-vp9',
    '-fs',String(TOTAL_MEDIA_LIMIT+1),padded],{...options,maxBuffer:8192});
   const stats=await fs.promises.stat(padded);
   if(!stats.size||stats.size>TOTAL_MEDIA_LIMIT)throw Error('invalid-video-attachment');
   clip=await fs.promises.readFile(padded);
   mimeType='video/webm';durationSeconds=1;
  }
  for(const edge of [320,160,80,40]){
   const frame=await exec(tools.ffmpeg,['-nostdin','-v','error',...input,'-map','0:v:0',
    '-vf',`scale=${edge}:${edge}:force_original_aspect_ratio=decrease`,
    '-frames:v','1','-threads','1','-f','image2pipe','-c:v','png','pipe:1'],
   {...options,encoding:'buffer',maxBuffer:512*1024});
   if(frame.stdout.length>0&&frame.stdout.length<=THUMBNAIL_LIMIT)
    return {mimeType,durationSeconds,inlineData:clip.toString('base64'),thumbnail:frame.stdout.toString('base64')};
  }
  throw Error('invalid-video-attachment');
 }catch{
  throw Error('invalid-video-attachment');
 }finally{
  await Promise.allSettled([fs.promises.unlink(original),fs.promises.unlink(padded)]);
  await fs.promises.rmdir(scratch).catch(()=>{});
 }
}
