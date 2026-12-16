# Changelog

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
