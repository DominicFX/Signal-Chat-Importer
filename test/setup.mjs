// Loaded before every test file: the tests validate the backups with libsignal's own validator (a dev dependency).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
process.env.SCI_VALIDATOR ??= path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers', 'libsignal.js');
