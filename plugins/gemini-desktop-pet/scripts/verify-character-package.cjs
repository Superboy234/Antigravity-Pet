const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),source=path.resolve(process.argv[2]),report=path.resolve(process.argv[3]);
const manifest=JSON.parse(fs.readFileSync(path.join(source,'package-manifest.json'),'utf8'));
for(const entry of manifest.files){const file=path.resolve(source,entry.path),relative=path.relative(source,file);assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));const bytes=fs.readFileSync(file);assert.equal(bytes.length,entry.bytes);assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),entry.sha256);}
const scratch=path.resolve(root,'../../.work/qa/gemini-desktop-pet'); fs.mkdirSync(scratch,{recursive:true});
process.env.GEMINI_PET_DATA=fs.mkdtempSync(path.join(scratch,'character-pack-import-'));
const {importCharacter}=require('../dist/characters.js'),p=importCharacter(path.join(source,'character.json'));
assert.equal(p.imagePaths.length,11);assert.equal(p.manifest.frameSources.length,132);
for(const image of p.imagePaths){const bytes=fs.readFileSync(image);assert.equal(bytes.subarray(1,4).toString(),'PNG');assert.equal(bytes.readUInt32BE(16),2048);assert.equal(bytes.readUInt32BE(20),1536);}
const result={id:p.manifest.id,atlases:p.imagePaths.length,frames:p.manifest.frameSources.length,allImagesResolved:true,standaloneImport:true,packageFilesHashVerified:manifest.files.length,releaseEligible:manifest.releaseEligible,scope:'Structural validation and isolated import only; not final animation acceptance'};
fs.writeFileSync(report,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
