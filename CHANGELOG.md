# Changelog

## 0.6.4

New: *What to import*
- Step 3 lets you leave out kinds of content (text, calls, photos, videos, voice messages and audio, stickers, files and contact cards) and
  import them in a later run. Left-out files are not read at all: importing only the text of an invented 400 MB export in the browser
  peaked at about 495 MB instead of about 2.9 GB. Command line: `--skip=video,audio`.
- Checked with tests: text first and the media in a second run give each message exactly once; an older and a newer export of the same chat
  can be imported (together or one after the other, in any order) without doubling the overlap.
- Placeholder lines of an export "without media" ("Bild weggelassen", "<Medien ausgeschlossen>", "image omitted") are skipped with one
  warning instead of becoming text messages. The phrases are from memory and **not verified** against real exports.

## 0.6.3

Fixes (browser version)
- A chosen or dropped export ZIP is read in place, piece by piece, instead of being copied into memory first. Measured in Chromium with a
  400 MB ZIP: +412 MB of memory before, +7 MB now. On an iPhone, adding an 800 MB WhatsApp ZIP made Safari reload the page silently.
- That is only the first of several copies. Importing and saving a 400 MB export still peaked at about **2.9 GB** (about six times its size),
  so very large exports still run out of memory. The page now warns when an export is larger than 250 MB and recommends the desktop
  version. Not tried on a real phone; the cause on the iPhone (memory) is likely but not proven.
- Fixed in 0.6.2 already: the recovery key is no longer offered to the browser's password manager.

## 0.6.2

Fixes
- The recovery key and the passwords of protected exports are no longer `type=password` fields: iOS Safari offered to save the key in the
  Passwords app after typing it. They are text fields drawn as dots (`-webkit-text-security`), with the attributes that password managers
  respect to stay away (`autocomplete=off`, `data-1p-ignore`, ...). *Show* still reveals the key. A browser that cannot draw the dots
  keeps a real password field, so the key is never shown in clear by mistake (and may then still be offered to the password manager).
- Open, not reproduced: on an iPhone the page reloaded after adding a WhatsApp ZIP (everything entered was gone). Only Chromium is available
  for testing, so the cause is unknown; low memory is a suspect (the ZIP is held in memory).

## 0.6.1

Fixes
- Phones: the buttons (privacy, time zone, language) moved below the title instead of squeezing it into a narrow column and running
  off the screen; popovers use the full width, long words and buttons wrap. Checked in Chromium with an iPhone-sized screen in all 11
  languages (no sideways scrolling); **not** tried on a real phone. Whether iOS Safari can pick the Signal backup *folder* with the
  *Browse* button is untested. A ZIP of the backup can only be dropped onto the page, not chosen with the button (so not on a phone yet).

## 0.6.0

New: merge duplicate chats
- Optional card *Merge duplicate chats* (window and browser version): pairs with the same phone number or the same name are proposed,
  the chat with a Signal account is kept (a button swaps the direction), or you pick two chats yourself. Nothing is merged unless ticked.
- The messages move into the kept chat, messages that exist in both are skipped, the emptied chat is removed; works together with an
  import in one run and writes a new backup (the original stays untouched). Previews show how many messages move.
- Limits: one-to-one chats only; the removed chat's contact stays in the backup, quotes/reactions in moved messages still point at it.
- Verified with libsignal's validator and automated tests (including Chromium); not restored in the real Signal app.

Docs
- The README now says that new chats are written as *not registered* contacts.

## 0.5.0

New: browser version (static files that any web server can host)
- The same program in a browser tab: choose the Signal backup folder (or drop it), recovery key, chat exports (ZIP or folders), download the
  finished backup as a ZIP or - in Chrome/Edge - write it into a folder. Nothing is uploaded (`connect-src 'none'`), nothing is stored.
- `npm run build:web` builds `dist-web/` (page, worker, `_headers`, `BUILD-HASHES.txt`).
- Voice messages stay Ogg/Opus in the browser (no ffmpeg); libsignal's validator is replaced by re-checking every new attachment.
- Verified in Chromium only: end-to-end runs with invented and with real test data; the output was validated by libsignal and had the same
  content (texts, times, directions, authors) as the desktop version; saving into a folder and as a ZIP gave identical files.

Internal changes
- The program no longer needs libsignal to derive keys or read/write a backup (own HKDF, checked to give the same keys); libsignal is used for validation only (`src/validate.js`).
- `src/api.js` holds all calls of the interface (shared by the local server and the browser version).

Fixes
- After unlocking a password-protected export the card wrongly said "Same chat as <itself>" (the export was compared with itself).

## 0.4.0

New: Telegram
- Telegram Desktop HTML export, also the password-protected variant (password asked in the card, keys only in RAM).
- Texts with styles and links, voice messages, stickers, GIFs, photos, files, locations, polls; replies and forwards as a prefix line.
- Groups are recognized from the member line in the page header (a group of two is no longer taken for a chat of two).
- Reactions are not imported (the export does not say who reacted); their number is reported as a warning.
- Verified with three real German exports only (a bot chat, a normal chat with texts and a small group); many cases are untested (see README).
- A protected export shows a locked card that asks for the password; creating the backup is disabled until every card is unlocked.

Changes
- Cleaning up an export now also forgets its keys (not only closing the ZIP file).
- Tests no longer leave temporary folders behind.

## 0.3.0

Security and privacy
- ZIP exports are read in place; nothing is unpacked to disk (strict reader: zip-slip, ZIP bomb, CRC and size checks).
- Optional encrypted scratch storage (AES-256-GCM, key only in RAM) in a folder of your choice for files dropped into the browser.
- Lock button and idle timeout wipe the recovery key and the opened chats from memory.
- Hardened local server: one-time start link, session cookie, Origin/Host/Fetch-Metadata checks, nonce-based CSP, size limits.
- Recovery key is never stored or passed as an argument: hidden prompt, `--key-file` or `SIGNAL_KEY`.
- Voice-conversion working file in RAM or a chosen folder (`--work-dir`), owner-only, overwritten and deleted; `--no-voice` avoids it.
- Output folder and files are owner-only; media of the old backup are copied instead of hard-linked.
- Electron window: sandbox, private session, permissions and navigation blocked (written, not yet run by the author).
- Exact dependency versions; `SECURITY.md` explains what is and is not protected.

Fixes found by restoring a test backup in Signal
- A `.vcf` with several contacts becomes one contact message per contact (Signal restores only one per message).
- NUL characters are removed (Signal cuts a text at the first NUL).

## 0.2.0

Multiple chats and exports in one run, merging of overlapping exports, duplicate detection, group chats, contacts, polls,
text formatting, 11 interface languages, time-zone setting, text in any script.

## 0.1.0

First pre-release: WhatsApp (iPhone, German) into a local Signal backup.
