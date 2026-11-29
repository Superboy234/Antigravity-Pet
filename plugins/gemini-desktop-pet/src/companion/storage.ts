import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';

export interface Repository<T> {
  get(): T;
  put(next: T): void;
  assertCurrent(): void;
}

/** A malformed snapshot stays on disk. Only ENOENT uses initial values. */
export function fileRepository<T>(file: string, initial: () => T, valid: (value: unknown) => value is T,
  onConflict: () => void = () => {}): Repository<T> {
  const read = () => {
    try { return fs.readFileSync(file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  };
  let raw = read();
  const parsed: unknown = raw === undefined ? initial() : JSON.parse(raw.toString('utf8'));
  if (!valid(parsed)) throw Error('companion-storage-invalid');
  let value: T = parsed;
  function assertCurrent() {
    const current = read();
    if (raw === undefined ? current === undefined : current?.equals(raw)) return;
    onConflict();
    throw Error('陪伴資料已在磁碟上變更，請重新啟動桌寵');
  }
  return {
    get: () => value,
    assertCurrent,
    put(next) {
      if (!valid(next)) throw Error('companion-storage-invalid');
      assertCurrent();
      const encoded = Buffer.from(JSON.stringify(next), 'utf8');
      fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
      const temporary = file + '.' + randomUUID() + '.tmp';
      try {
        const fileHandle = fs.openSync(temporary, 'wx', 0o600);
        try { fs.writeFileSync(fileHandle, encoded); fs.fsyncSync(fileHandle); }
        finally { fs.closeSync(fileHandle); }
        assertCurrent();
        fs.renameSync(temporary, file);
      } catch (error) {
        try { fs.unlinkSync(temporary); } catch {}
        throw error;
      }
      raw = encoded;
      value = next;
    },
  };
}
