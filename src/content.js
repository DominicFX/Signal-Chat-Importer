// "What to import": the kinds of content a run may leave out. A message that is left out is not written at all (no placeholder),
// so a later run that includes it adds it cleanly, and the duplicate check keeps what is already there.
// The kind of an attachment is guessed from the flags of the source and from the file name, BEFORE the file is read: a skipped
// file is never loaded (that is what keeps the memory small when only the text is imported).

export const CONTENT_KINDS = ['text', 'calls', 'image', 'video', 'audio', 'sticker', 'file'];

const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.heif', '.bmp', '.tif', '.tiff']);
const VIDEO = new Set(['.mp4', '.mov', '.m4v', '.3gp', '.webm', '.mkv', '.avi', '.mpg', '.mpeg']);
const AUDIO = new Set(['.opus', '.ogg', '.oga', '.m4a', '.mp3', '.aac', '.wav', '.amr', '.flac']);

const extOf = (name) => { const i = String(name ?? '').lastIndexOf('.'); return i < 0 ? '' : String(name).slice(i).toLowerCase(); };

/** The content kind of a normalized message (see src/sources/README.md), or null for messages that are never imported. */
export function contentKindOf(m) {
  switch (m.kind) {
    case 'text': case 'poll': case 'deleted': return 'text';
    case 'call': return 'calls';
    case 'attachment': {
      if (m.sticker || /-STICKER-/.test(m.file ?? '')) return 'sticker';
      if (m.voice || /-AUDIO-/.test(m.file ?? '')) return 'audio';
      const ext = extOf(m.file);
      return IMAGE.has(ext) ? 'image' : VIDEO.has(ext) ? 'video' : AUDIO.has(ext) ? 'audio' : 'file';
    }
    default: return null;
  }
}

/** `content` is an object like { image: false }: a kind is imported unless it is switched off explicitly. */
export const isLeftOut = (content, m) => {
  if (!content) return false;
  const kind = contentKindOf(m);
  return kind !== null && content[kind] === false;
};

/** Takes what the interface sends and keeps only known kinds with a real boolean. */
export function cleanContent(input) {
  const out = {};
  for (const k of CONTENT_KINDS) if (input && typeof input[k] === 'boolean') out[k] = input[k];
  return out;
}
