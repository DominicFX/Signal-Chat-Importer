// `node:buffer` for the browser build.
import { Buffer } from 'buffer';
export { Buffer };
export const constants = { MAX_LENGTH: 2 ** 31 - 1, MAX_STRING_LENGTH: 2 ** 29 - 24 };
export default { Buffer, constants };
