import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtinModules } from 'node:module';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

// The downloadable app holds only what "build.files" names. A library the program imports but that is only a development
// dependency works on the developer's computer and is missing in the download.
test('every library the app imports is a runtime dependency and is packed', () => {
  const skip = new Set(['codec-entry.js', 'codec.bundle.js']); // bundled into one file before packing
  const used = new Set();
  for (const dir of ['src', 'electron']) {
    for (const f of fs.readdirSync(path.join(root, dir), { recursive: true })) {
      if (!/\.(c|m)?js$/.test(f) || skip.has(path.basename(f))) continue;
      for (const m of fs.readFileSync(path.join(root, dir, f), 'utf8').matchAll(/^\s*(?:import|export)\b[^'"\n]*?from\s+['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\)/gm)) {
        const name = m[1] ?? m[2];
        if (name.startsWith('.') || name.startsWith('node:') || builtinModules.includes(name) || name === 'electron') continue;
        used.add(name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/'));
      }
    }
  }
  for (const name of used) {
    assert.ok(pkg.dependencies?.[name], `${name} is imported but not in "dependencies"`);
    assert.ok(pkg.build.files.includes(`node_modules/${name}/**`), `${name} is not named in build.files`);
  }
  assert.ok(used.has('jpeg-js'));
  assert.ok(!pkg.dependencies['ffmpeg-static'], 'ffmpeg is not part of the program');
});
