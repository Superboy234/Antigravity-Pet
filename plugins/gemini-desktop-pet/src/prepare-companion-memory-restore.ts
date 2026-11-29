import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {initialMemory, isMemoryState, restoreMemorySnapshot} from './companion/memory';
import {fileRepository} from './companion/storage';

const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

function readSnapshot(file: string) {
  const bytes = fs.readFileSync(file);
  const snapshot: unknown = JSON.parse(bytes.toString('utf8'));
  if (!isMemoryState(snapshot)) throw Error('companion-storage-invalid');
  return {snapshot, sha256: sha256(bytes)};
}

function main() {
  const [currentPath, backupPath, stagingDirectory, ...extra] = process.argv.slice(2);
  if (!currentPath || !backupPath || !stagingDirectory || extra.length) {
    throw Error('Usage: prepare-companion-memory-restore <current memory.json> <backup memory.json> <staging directory>');
  }
  const current = readSnapshot(currentPath);
  const backup = readSnapshot(backupPath);
  const merged = restoreMemorySnapshot(current.snapshot, backup.snapshot, sha256);
  const dir = fs.mkdtempSync(path.join(path.resolve(stagingDirectory), 'memory-restore-'));
  const file = path.join(dir, 'memory.json');
  fileRepository(file, initialMemory, isMemoryState).put(merged);
  console.log(JSON.stringify({file, currentSha256: current.sha256, backupSha256: backup.sha256,
    stagedSha256: sha256(fs.readFileSync(file)), entries: merged.entries.length}));
}

if (require.main === module) {
  try { main(); }
  catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
