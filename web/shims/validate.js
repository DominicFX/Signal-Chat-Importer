// `src/validate.js` can load an optional validator from disk, which a browser cannot do.
// The browser version never validates this way: every new attachment is verified instead.
export async function loadValidator() { return null; }
