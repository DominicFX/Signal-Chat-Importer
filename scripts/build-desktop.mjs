// Bundles the voice conversion for the hidden window of the desktop app (electron/codec.bundle.js).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
await build({ entryPoints: [path.join(root, 'electron/codec-entry.js')], outfile: path.join(root, 'electron/codec.bundle.js'), bundle: true, format: 'iife', platform: 'browser', target: 'chrome130', inject: [path.join(root, 'web/shims/inject.js')], logLevel: 'warning' });
console.log('built electron/codec.bundle.js');
