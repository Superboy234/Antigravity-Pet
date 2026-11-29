export const MIB=1024*1024;
export const TOTAL_MEDIA_LIMIT=20*MIB;
export const PDF_MIME='application/pdf';
export const IMAGE_ATTACHMENT_TYPES=new Map([
 ['png','image/png'],['jpg','image/jpeg'],['jpeg','image/jpeg'],['webp','image/webp'],
]);
export const VIDEO_ATTACHMENT_TYPES=new Map([['mp4','video/mp4'],['webm','video/webm']]);
export const DOCUMENT_ATTACHMENT_TYPES=new Map([
 ['pdf',PDF_MIME],['doc','application/msword'],['xls','application/vnd.ms-excel'],['ppt','application/vnd.ms-powerpoint'],
 ['docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
 ['xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
 ['pptx','application/vnd.openxmlformats-officedocument.presentationml.presentation'],
 ['zip','application/zip'],
]);
const AUDIO_ATTACHMENT_TYPES=new Map([
 ['wav','audio/wav'],['mp3','audio/mp3'],['m4a','audio/m4a'],['aac','audio/aac'],
 ['ogg','audio/ogg'],['flac','audio/flac'],['opus','audio/opus'],['weba','audio/webm'],
]);
export const ATTACHMENT_TYPES=new Map([
 ['txt','text/plain'],['csv','text/csv'],['md','text/markdown'],['json','application/json'],
 ...IMAGE_ATTACHMENT_TYPES,...DOCUMENT_ATTACHMENT_TYPES,...AUDIO_ATTACHMENT_TYPES,...VIDEO_ATTACHMENT_TYPES,
]);
export const NEW_ATTACHMENT_FORMATS=new Set([
 ...DOCUMENT_ATTACHMENT_TYPES.keys(),...AUDIO_ATTACHMENT_TYPES.keys(),...VIDEO_ATTACHMENT_TYPES.keys(),
]);
const documentMimes=new Set(DOCUMENT_ATTACHMENT_TYPES.values());
export function stagesAsArtifact(mimeType:string){return documentMimes.has(mimeType)||mimeType.startsWith('video/');}
export function fileLimit(extension:string){
 if(DOCUMENT_ATTACHMENT_TYPES.has(extension)&&extension!=='zip')return 10*MIB;
 if(NEW_ATTACHMENT_FORMATS.has(extension))return TOTAL_MEDIA_LIMIT;
 return MIB;
}
export function artifactDisplayName(name:string){
 return name.trim().replace(/\p{Cc}/gu,'').replace(/[\s%]/gu,'_');
}
