import fs from 'node:fs';
import path from 'node:path';

export function createTestDirectory(prefix='run-') {
 const root=path.resolve(__dirname,'../../../../.work/qa/antigravity-bridge');
 fs.mkdirSync(root,{recursive:true});
 return fs.mkdtempSync(path.join(root,prefix));
}
