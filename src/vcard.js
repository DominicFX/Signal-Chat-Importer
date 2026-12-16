// Minimal vCard reader (versions 2.1 / 3.0 / 4.0) for contact cards that chat apps export as .vcf files.
// It reads names, phone numbers, e-mail addresses and the organization. Photos and postal addresses are not used yet.

const unfold = (text) => text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '');
const unescape = (v) => v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
// "TEL;type=CELL;type=VOICE;waid=123" -> { name: 'TEL', params: ['CELL', 'VOICE', ...] }
function parseKey(key) {
  const [name, ...rest] = key.split(';');
  const params = rest.flatMap((p) => { const [k, v] = p.split('='); return (v ?? k).split(',').map((x) => x.trim().toUpperCase()); });
  return { name: name.toUpperCase().replace(/^ITEM\d+\./, ''), params };
}

/** Phone number types as used in Signal contact messages. */
export const PHONE_TYPE = { HOME: 1, MOBILE: 2, WORK: 3 };
function phoneType(params) {
  if (params.includes('CELL') || params.includes('MOBILE') || params.includes('IPHONE')) return PHONE_TYPE.MOBILE;
  if (params.includes('WORK')) return PHONE_TYPE.WORK;
  if (params.includes('HOME')) return PHONE_TYPE.HOME;
  return 0;
}

/** @returns {{given: string, family: string, phones: {value: string, type: number}[], emails: string[], organization: string}[]} */
export function parseVcard(text) {
  const out = [];
  let cur = null;
  for (const line of unfold(text).split('\n')) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const { name, params } = parseKey(line.slice(0, i));
    const value = line.slice(i + 1);
    if (name === 'BEGIN' && value.trim().toUpperCase() === 'VCARD') { cur = { given: '', family: '', fn: '', phones: [], emails: [], organization: '' }; continue; }
    if (name === 'END') { if (cur) out.push(cur); cur = null; continue; }
    if (!cur) continue;
    if (name === 'N') { const p = value.split(';').map(unescape); cur.family = p[0] ?? ''; cur.given = p[1] ?? ''; }
    else if (name === 'FN') cur.fn = unescape(value);
    else if (name === 'TEL') {
      const digits = value.replace(/[^\d+]/g, '');           // "+49 170 123" -> "+49170123"
      if (digits.replace(/\D/g, '')) cur.phones.push({ value: digits, type: phoneType(params) });
    } else if (name === 'EMAIL' && value.trim()) cur.emails.push(value.trim());
    else if (name === 'ORG') cur.organization = unescape(value.split(';')[0] ?? '');
  }
  for (const c of out) { if (!c.given && !c.family) c.given = c.fn; delete c.fn; }
  return out.filter((c) => c.given || c.family || c.phones.length || c.emails.length);
}
