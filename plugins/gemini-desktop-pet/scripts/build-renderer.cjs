const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {buildSync} = require('esbuild');

const project = path.resolve(__dirname, '..');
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
if (!process.argv.includes('--check')) {
  for (const file of renderer.outputFiles) fs.writeFileSync(file.path, file.contents);
}
