// `src/validate.js` uses Signal's own validator, which is native code and cannot run in a browser.
// The browser version never calls it (the API is created with `light: true`): every new attachment is verified instead.
export function validateMain() { throw new Error("Signal's validator is only available in the desktop version."); }
