// Parts of Node that do not exist in the browser. The browser version never calls them (no voice conversion, no
// native key file dialogs); if it ever does, it fails loudly instead of doing something unexpected.
const no = (what) => () => { throw new Error(`${what} is not available in the browser version`); };
export const spawnSync = no('Running programs');
export const spawn = no('Running programs');
export const createRequire = () => no('Loading native modules');
export const tmpdir = () => '/tmp';
export const platform = () => 'browser';
export const fileURLToPath = (u) => String(u).replace(/^file:\/\//, '');
export default { spawnSync, spawn, createRequire, tmpdir, platform, fileURLToPath };
