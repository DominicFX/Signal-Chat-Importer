# Changelog

## 0.7.2

Big single files in the browser
- A real iPhone ended the page while the import read a 330 MB video: the debug report of 0.7.1 showed the last step ("about to read file
  no. 164, 330 MB"). Reading, hashing, padding, encrypting and joining one file held about five copies of it in memory.
- Files of 16 MB and more are now **read in 4 MB pieces** from the ZIP (stored, or compressed with streaming inflate), **encrypted piece by
  piece** (AES-CBC and HMAC with a running state) and **written to the browser's disk as they are made**; the check after writing reads
  them back in pieces as well. The result is the same format (tests compare it with the one-piece version and with Node's AES).
- Measured in Chromium with one invented 330 MB video: peak memory of the whole browser **2403 MB -> 980 MB**.
- Not covered: a dropped export *folder* (its big files are still read whole), a browser without OPFS (memory as before), the desktop
  version (plenty of memory there). Not tested on the iPhone itself.

## 0.7.1

Finding out why a phone ends the page
- The debug report now says **where an earlier page ended** when a tab was ended by the system (no error, no "pagehide"): the last step, the last
  media progress and a plain explanation. iPhones do not report memory, so the report shows what can be known instead: how many files and
  MB were read, the size of a big file **before** it is read, how much sits on the browser's disk, how much the virtual file system holds in
  memory after each main step, how much was read from a chosen file (every 100 MB), and the stages of saving the ZIP.
- On iPhone and iPad the part size defaults to 500 MB (1 GB elsewhere).
- This does not fix a crash by itself; it makes the next report show where it happens.

## 0.7.0

Large chats in the browser
- New attachments are written (already encrypted) to a temporary file in the browser's own file storage (OPFS) instead of being kept in
  memory, and the result is put together from slices of that file. Peak memory of the whole browser fell from 1371 MB to 1006 MB with an
  invented 419 MB export of photos (what the import adds on top of the export: about 880 MB to about 510 MB). One huge file is still
  handled in memory. Without OPFS (or when it fails) the old behaviour applies. A leftover file of a closed tab is deleted at the next visit.
- The result can be saved in **several ZIPs** (about 500 MB / 1 GB / 2 GB; default 1 GB; one ZIP is possible): unzip all parts into the same folder.
- Fewer copies while encrypting and while the cipher shim finishes a file.
- Not tested: iPhone/Safari (no WebKit here); real exports of 800 MB or more.

Debug page
- The debug page moved to **`/importer/debug/`** (the old `/debug/` redirects there).
- New **debug tools** (only there): take chats out of the new backup (with their messages and the media only they used), and protect
  the result with a **new recovery key** (random suggestion with a copy button), so a trimmed copy can be handed on without the real key.
  Checked with libsignal's validator: the result opens with the new key and not with the old one. Contact entries of removed chats stay.

## 0.6.9

Fixes
- WhatsApp: a call that a Focus mode silenced ("Stummgeschalteter Videoanruf. Fokusstatus", also "Stummgeschalteter Sprachanruf") was imported
  as a text written by the chat partner. It is now a missed call. The wording comes from one report; other Focus texts may exist (an unknown
  call status is reported as a warning, a line that does not start like a call is still a text).

## 0.6.8

Fixes
- **Creating the backup failed with "undefined is not an object (evaluating 'list[i2].length')"** on a real account. The check after
  writing the backup crashed on attachments that were never downloaded to the phone (they only exist on Signal's servers; they have no
  file key and no hash and nothing in `files/`). Such attachments are now skipped and counted (`notStored`). This was also a bug of the
  desktop version. (The cause was found from the error text and reproduced with a test; it was not seen on the reporter's own data, so
  if the error stays, the new debug report shows where.)

New
- **Debug page `/debug/`** and a **debug report**: steps of a run with timings, every error with its stack trace, the browser's limits and,
  after a reload, what the page did before (a tab closed by the browser for lack of memory is recognised). Names and numbers are replaced,
  there is no message text and no key. A *Copy report* button, a self-check and *Clear log* are there. On the normal page the report appears
  once something fails. The log lives in the tab's `sessionStorage` (at most 200 lines) until the tab is closed.

## 0.6.7

- The version is shown next to the title on every page of the program (desktop window, local page and browser version), so bug
  reports can name it.

## 0.6.6

- The drop-down of existing Signal chats (and the two drop-downs of the manual merge) got a **search field** (name or phone number, accents
  and case ignored). A real account can have hundreds of chats: contacts that only have an account id (no name, number or username) are
  hidden until you search for them, the list starts with the most active chats, and a number is no longer written twice ("+49... (+49...)").
- Typing a phone number for a **new chat** now shows at once if the backup already has a chat with that number ("The backup already has a
  chat with this number: ...") with a button to add to that chat instead, instead of failing only when the backup is created.

## 0.6.5

Fixes
- *Merge duplicate chats* suggested far too many pairs: the name comparison ignored digits, so "Contact 62", "Contact 65" and
  "Contact 141" all counted as "the same name" and every pair was listed (a backup with 246 chats gave a very long list). Suggestions are now
  strict: only between a chat without a Signal account and one with an account, the very same name (digits kept) or the same number,
  and only when the match is unique. Two accounts with the same name, or several candidates, are not suggested (pick them by hand).
- Not changed: the star suggestion for the target chat of an export still compares names without digits (it is only a hint).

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
