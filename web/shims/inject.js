// Globals the shared core expects from Node (injected into the browser bundle).
import { Buffer } from 'buffer';
export { Buffer };
export const process = { env: {}, platform: 'browser', argv: [] };
