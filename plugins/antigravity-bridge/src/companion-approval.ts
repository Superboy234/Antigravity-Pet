import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {COMPANION_VERSION, isRecord, type CompanionDescription} from './companion-contract';
import {BRIDGE_VERSION, DESKTOP_2321_HASH, DESKTOP_2340_HASH, DESKTOP_2340_ZH_CN_HASH, DESKTOP_2351_HASH, DESKTOP_2400_HASH} from './version';

export const COMPANION_APPROVAL_FILE = 'validated-companion.json';
export const NATIVE_ADAPTER_VERSION = 1;
export const NATIVE_DESKTOP_2321 = {
  executable: 'aeaf47c28ac1b7406f27ae610dded0e4c8e2f972f553d8840cdee7db767bf1e8',
  asar: DESKTOP_2321_HASH,
  languageServer: '65cdb8d132fc61056625081be7d07d4d22f57eba485de7edf0d24d98e77c891f',
} as const;
const NATIVE_DESKTOP_2340 = {
  executable: 'e6e079e99befbfe2786e7587a480117772e5ca974d0169f37e6dc996e0294858',
  asar: DESKTOP_2340_HASH,
  languageServer: 'cc94d648c39a67c293d0fdc8befc51e953d1a8f55617bf49fff69885ba475db9',
} as const;
const NATIVE_DESKTOP_2351 = {
  executable: 'fdf8a0a6af474d54301740bdf0144d95a30be3105d96a2cb39bb8086278513ac',
  asar: DESKTOP_2351_HASH,
  languageServer: '73ce9a2405b455a93d1f13db2ae555da50406110217a349b6dd85c377fbdb9d1',
} as const;
const nativeDesktops = [NATIVE_DESKTOP_2321, NATIVE_DESKTOP_2340, NATIVE_DESKTOP_2351,
  {...NATIVE_DESKTOP_2340, asar: DESKTOP_2340_ZH_CN_HASH}];
type NativeDesktop = {executable: string; asar: string; languageServer: string};

// An isolated QA run may identify this build. Managed approval still uses nativeDesktops only.
export const QA_DESKTOP_2400 = {
  executable: '9e84b585134a02748a98de45fc8218fb995abc6bd15a48bb3ed667565d05306f',
  asar: DESKTOP_2400_HASH,
  languageServer: '9120f81fc34ad378eabe75d378384c25397c9d8c1a58cc0de1538afad9e49489',
} as const;

export function matchesQaDesktop(desktop: NativeDesktop): boolean {
  return matchesNativeDesktop(desktop) || (desktop.executable === QA_DESKTOP_2400.executable &&
    desktop.asar === QA_DESKTOP_2400.asar && desktop.languageServer === QA_DESKTOP_2400.languageServer);
}

export function matchesNativeDesktop(desktop: NativeDesktop): boolean {
  return nativeDesktops.some(expected => desktop.executable === expected.executable && desktop.asar === expected.asar &&
    desktop.languageServer === expected.languageServer);
}

export function nativeDesktopIdentity(resources: string, asar = nativeFileSha256(path.join(resources, 'app.asar'))): NativeDesktop {
  return {
    executable: nativeFileSha256(path.join(resources, '../Antigravity.exe')),
    asar,
    languageServer: nativeFileSha256(path.join(resources, 'bin/language_server.exe')),
  };
}

/** Rejects an unlisted App by its small archive before hashing both large executables. */
export function managedDesktopIdentity(resources: string): NativeDesktop {
  const asar = nativeFileSha256(path.join(resources, 'app.asar'));
  if (!nativeDesktops.some(expected => expected.asar === asar)) throw Error('companion-native-fingerprint-mismatch');
  return nativeDesktopIdentity(resources, asar);
}

const eligibleCapabilities = [
  'history', 'events', 'sync', 'receipt', 'send', 'create', 'persona', 'personaStatus', 'memoryRule', 'automaticTurns',
] as const satisfies readonly (keyof CompanionDescription['capabilities'])[];
export type NativeCapability = typeof eligibleCapabilities[number];
export type NativeApproval = ReadonlySet<NativeCapability>;

const isHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function nativeFileSha256(file: string): string {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(file) !== file) throw Error('companion-native-isolation-required');
  const hash = createHash('sha256'), bytes = Buffer.alloc(1024 * 1024), fd = fs.openSync(file, 'r');
  try {
    for (let length; (length = fs.readSync(fd, bytes)) > 0;) hash.update(bytes.subarray(0, length));
  } finally {fs.closeSync(fd);}
  return hash.digest('hex');
}

export function nativeAdapterFingerprint(plugin = path.dirname(__dirname)): string {
  const dist = path.join(plugin, 'dist');
  const files = [path.join(plugin, 'plugin.json')];
  function visit(dir: string) {
    for (const entry of fs.readdirSync(dir, {withFileTypes:true})) {
      if (dir === dist && entry.name === 'tests') continue;
      const file = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw Error('companion-native-approval-invalid');
      if (entry.isDirectory()) visit(file);
      else if (entry.name.endsWith('.js')) files.push(file);
    }
  }
  visit(dist);
  const relativePaths = files.map(file => path.relative(plugin, file).split(path.sep).join('/')).sort();
  const sealed = relativePaths.map(relative => [relative, nativeFileSha256(path.join(plugin, relative))]);
  return createHash('sha256').update(JSON.stringify(sealed)).digest('hex');
}

export function readNativeApproval(data: string, desktop: () => NativeDesktop = () => NATIVE_DESKTOP_2321): NativeApproval | undefined {
  const file = path.join(data, COMPANION_APPROVAL_FILE);
  let stat: fs.Stats;
  try {stat = fs.lstatSync(file);}
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const invalid = () => Error('companion-native-approval-invalid');
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 8192 || fs.realpathSync(file) !== file) throw invalid();
  let proof: unknown;
  try {proof = JSON.parse(fs.readFileSync(file, 'utf8'));}
  catch (error) {
    if (error instanceof SyntaxError) throw invalid();
    throw error;
  }
  if (!isRecord(proof) || proof.schemaVersion !== 1 || proof.protocolVersion !== COMPANION_VERSION ||
      proof.adapterVersion !== NATIVE_ADAPTER_VERSION || proof.bridgeVersion !== BRIDGE_VERSION ||
      !isHash(proof.adapterSha256) || !isRecord(proof.desktop) || !isRecord(proof.evidence)) throw invalid();
  const observed = desktop();
  if (!matchesNativeDesktop(observed) || proof.desktop.executable !== observed.executable || proof.desktop.asar !== observed.asar ||
      proof.desktop.languageServer !== observed.languageServer) throw Error('companion-native-fingerprint-mismatch');
  if (proof.adapterSha256 !== nativeAdapterFingerprint()) throw invalid();

  const evidence = proof.evidence;
  const allowed = new Set(eligibleCapabilities.filter(capability => Object.hasOwn(evidence, capability) && isHash(evidence[capability])));
  if (!allowed.size || allowed.size !== Object.keys(evidence).length) throw invalid();
  if ((allowed.has('create') || allowed.has('automaticTurns')) && !allowed.has('send') ||
      allowed.has('automaticTurns') && (!allowed.has('persona') || !allowed.has('personaStatus')) ||
      allowed.has('send') && !allowed.has('receipt') || allowed.has('sync') && (!allowed.has('events') || !allowed.has('history')) ||
      allowed.has('persona') && !allowed.has('personaStatus')) throw invalid();
  return allowed;
}
