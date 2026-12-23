import fs from 'node:fs';
import path from 'node:path';
import {after} from 'node:test';

const directories: string[] = [];
after(() => {
  for (const directory of directories) {
    fs.rmSync(directory, {recursive: true, force: true, maxRetries: 5});
  }
});

export function createTestDirectory(prefix = 'run-') {
  const root = path.resolve(__dirname, '../../../../.work/qa/antigravity-bridge');
  fs.mkdirSync(root, {recursive: true});
  const directory = fs.mkdtempSync(path.join(root, prefix));
  directories.push(directory);
  return directory;
}
