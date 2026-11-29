import fs from 'node:fs';
import path from 'node:path';

export function createTestDirectory() {
 const root=path.resolve(__dirname,'../../../../.work/qa/gemini-desktop-pet');
 fs.mkdirSync(root,{recursive:true});
 return fs.mkdtempSync(path.join(root,'run-'));
}
