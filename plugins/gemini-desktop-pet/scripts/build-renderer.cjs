const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const project = path.resolve(__dirname, '..');
const bundle = path.join(project, 'dist/renderer.js'), partial = bundle + '.tmp';
const checking = process.argv.includes('--check');
// A scanner or a running pet can hold the bundle open for a moment.
function unlocked(change) {
  for (let attempt = 0; ; attempt++) {
    try { return change(); }
    catch (error) {
      if (attempt === 9 || !['EPERM','EACCES','EBUSY'].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
}
// tsc has already written a CommonJS dist/renderer.js; the updater only rejects a tree without one.
// Removing it first also covers a build that is killed.
if (!checking) {
  process.on('exit', code => {
    if (code) for (const file of [partial,bundle]) fs.rmSync(file, {force:true});
  });
  unlocked(() => fs.rmSync(bundle, {force:true}));
}
const {buildSync} = require('esbuild');

const options = {absWorkingDir:project, bundle:true, platform:'browser', metafile:true,
  define:{'process.env.NODE_ENV':'"production"'}, logOverride:{
  'unsupported-dynamic-import':'error', 'unsupported-require-call':'error', 'indirect-require':'error',
}};
const contract = [
  'pet/bridge-sdk/companion-contract.js', 'pet/bridge-sdk/protocol.js',
];
const protectedEntries = ['src/companion/core.ts','src/companion/memory.ts','src/companion/presentation.ts'];
for (const entry of protectedEntries) {
  const {metafile} = buildSync({...options, entryPoints:[entry], write:false});
  const permitted = new Set([entry,...contract]);
  assert.deepEqual(Object.keys(metafile.inputs).filter(file=>!permitted.has(file)), [],
    `${entry} may use the companion contract and injected dependencies`);
}

const view = 'src/companion-view.tsx';
const viewInputs = buildSync({...options, entryPoints:[view], write:false}).metafile.inputs;
const viewFiles = new Set([view,'src/companion/presentation.ts',...contract]);
assert.deepEqual(Object.keys(viewInputs).filter(file=>!viewFiles.has(file) &&
  !/^node_modules\/(?:react(?:-dom)?|scheduler|@radix-ui\/[^/]+)\//.test(file)), [],
  'Companion UI may use presentation, the contract and React UI dependencies');

const renderer = buildSync({
  ...options, entryPoints: ['src/renderer.tsx'], outfile: 'dist/renderer.js', write: false, minify:true,
});
assert.ok(!Object.keys(renderer.metafile.inputs).some(file=>file.endsWith('.development.js')),
  'Renderer must not ship development dependencies');
assert.deepEqual(Object.keys(renderer.metafile.inputs)
  .filter(file => (/^src\/companion\//.test(file) && file !== 'src/companion/presentation.ts') ||
    (/^pet\/bridge-sdk\//.test(file) && !contract.includes(file))), [],
  'Renderer may use companion types and presentation helpers');
if (!checking) {
  assert.deepEqual(renderer.outputFiles.map(file=>path.resolve(file.path)), [bundle], 'Renderer must be one bundle');
  fs.writeFileSync(partial, renderer.outputFiles[0].contents);
  unlocked(() => fs.renameSync(partial, bundle));
}
