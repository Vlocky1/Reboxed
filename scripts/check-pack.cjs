// After packing: every module the app needs must be inside app.asar, or the build stops.
// (Tested next to the sources, the packed app would find a missing module in the project's node_modules.)
const path = require('node:path');
const asar = require('@electron/asar');

exports.default = async ({ appOutDir }) => {
  const file = path.join(appOutDir, 'resources', 'app.asar');
  const entries = new Set(asar.listPackage(file).map((p) => p.replaceAll('\\', '/').replace(/^\//, '')));
  const read = (dir) => JSON.parse(asar.extractFile(file, path.normalize(dir ? `${dir}/package.json` : 'package.json')).toString('utf8'));
  const find = (from, name) => {
    for (let dir = from; ; dir = dir.includes('/node_modules/') ? dir.slice(0, dir.lastIndexOf('/node_modules/')) : '') {
      const at = `${dir ? `${dir}/` : ''}node_modules/${name}`;
      if (entries.has(`${at}/package.json`)) return at;
      if (!dir) return null;
    }
  };
  const missing = []; const seen = new Set(); const todo = [''];
  while (todo.length) {
    const dir = todo.pop();
    if (seen.has(dir)) continue;
    seen.add(dir);
    for (const name of Object.keys(read(dir).dependencies ?? {})) {
      const at = find(dir, name);
      if (at) todo.push(at); else missing.push(`${name} (needed by ${dir || 'the app'})`);
    }
  }
  if (missing.length) throw new Error(`Modules missing from app.asar:\n  ${missing.join('\n  ')}`);
  console.log(`  • modules in app.asar: ${seen.size - 1}, none missing`);
};
