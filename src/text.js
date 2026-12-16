// Helpers for text in any script (Cyrillic, Chinese, Arabic, Hindi, Bengali, Urdu, emoji, ...).

/** Decimal digits of any script (Arabic-Indic, Persian/Urdu, Devanagari, Bengali, fullwidth ...) -> ASCII 0-9. */
export function asciiDigits(s) {
  return String(s ?? '').replace(/\p{Nd}/gu, (ch) => {
    const cp = ch.codePointAt(0);
    // Decimal digits come in runs of ten starting at a code point whose value is 0; find the start of this run.
    let zero = cp;
    while (zero > 0 && /\p{Nd}/u.test(String.fromCodePoint(zero - 1)) && cp - zero < 9) zero--;
    return String(cp - zero);
  });
}

/** Invisible direction marks that WhatsApp and Signal add or drop differently: LRM, RLM, ALM, embeddings, isolates. */
export const BIDI_MARKS = /[‎‏؜‪-‮⁦-⁩]/g;
export const stripBidi = (s) => String(s ?? '').replace(BIDI_MARKS, '');

/** Is `a` the same name as `b` apart from Unicode normalization? (e.g. "e" + combining accent vs the single letter) */
export const sameName = (a, b) => a.normalize('NFC') === b.normalize('NFC');

/** A file name for an uploaded export: letters of every script stay (the chat title is taken from it), unsafe characters go. */
export function safeFileName(name, fallback = 'export.zip') {
  const base = String(name ?? '').split(/[\\/]/).pop().normalize('NFC');
  const safe = base.replace(/[^\p{L}\p{M}\p{N}.\-_ ()]/gu, '_');
  return safe.replace(/[._ ]/g, '') ? safe : fallback;
}
