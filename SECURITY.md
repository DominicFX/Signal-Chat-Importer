# Security and privacy

Signal Chat Importer handles the most private data you have: your chats, your media and the recovery key of your
Signal backup. This page says what the program does to protect them, and, just as important, what it **cannot** do.

## What it does not protect against

No program can protect data from the computer it runs on. If your operating system, your user account or the
program's process is already controlled by someone else (malware, a remote administrator, a keylogger, a malicious
browser extension, someone with physical access to an unlocked machine), they can read what you read and type.
The measures below reduce **where and for how long** readable data exists. They do not change that.

Also not covered: the swap file / hibernation file (use full-disk encryption), crash dumps made by the operating
system, screenshots or screen recording, and the clipboard when you paste the key.

## What it is designed to protect against

A lost or stolen computer, other users of the same computer, and leftovers on the disk after the program has closed
(or crashed).

| Data | Where it lives | Measure |
|---|---|---|
| Recovery key | RAM only | Never written to a file, a log or the preferences. The command line reads it from a hidden prompt, `--key-file`, or the `SIGNAL_KEY` variable (removed from the process environment right after reading); it is never taken from an argument, so it stays out of the shell history and the process list. The program keeps the derived keys, not the text, and wipes them on lock. JavaScript cannot reliably overwrite a string, so a memory dump of a running process could still contain the typed key until the process exits. |
| Export ZIPs | read in place | ZIP exports are **not extracted**. Entries are read straight from the file (or from memory), so there is no unpacked copy of your chats on disk. |
| Files dropped into the browser UI | RAM, or encrypted spool | Default: RAM. Optional (privacy panel): an encrypted spool in a folder you choose, for example on an encrypted drive. It uses AES-256-GCM in 64 KiB chunks with a random key that exists only in RAM; chunks are authenticated, so tampering or truncation is detected. Removed on lock and on exit. |
| Voice messages | working file | Converting Ogg/Opus to AAC needs a plain file for ffmpeg. It is created in the folder you chose (`--work-dir`), otherwise in RAM (`/dev/shm`) where available, otherwise in the system temp folder, with mode `0600`, overwritten and deleted right after. ffmpeg starts with an empty environment (no key variables) and no standard streams. Switch conversion off (`--no-voice` or the privacy panel) and no plain media file is ever written. |
| Output | the folder you choose | The result is an encrypted Signal backup, but it is still a copy of your history: the output folder is created with mode `0700` and every file with `0600`. Media from your existing backup are copied (not hard-linked), so the originals are never touched. |
| Preferences | one small file | Only language, time zone and your privacy choices (including the spool folder, if you chose one). No chat content, names, paths of exports or keys. |

On Windows the file modes have no effect; rely on the permissions of the folder you choose (or a BitLocker drive).
Deleting files on SSDs and journaling file systems does not guarantee that the bytes are gone, which is why
nothing readable is written in the first place wherever that was possible.

## Lock and idle timeout

*Forget key and wipe data now* (privacy panel) and an idle timeout (default 15 minutes, configurable, can be set to
never) drop the derived keys and the parsed backup, close the opened exports and delete the spool. Running imports are
never interrupted by the timeout.

## The local interface

`npm run ui` starts a web server bound to `127.0.0.1` on a random port; the desktop app uses the same server inside its
window. Other programs on your computer can reach a local port, so it is locked down:

- The start link carries a one-time token and works **once**; it sets an `HttpOnly`, `SameSite=Strict` session cookie.
  Without the cookie every API call is answered with `404`.
- API calls must be `POST`, carry a custom header, a matching `Origin`, and `Sec-Fetch-Site: same-origin`
  (protects against other web pages sending requests, "CSRF"); the `Host` header must be `127.0.0.1:<port>`
  (protects against DNS rebinding).
- Strict Content-Security-Policy with a per-response nonce (no `unsafe-inline` scripts), `nosniff`, no referrer,
  no framing, `no-store`. JSON bodies are limited to 2 MiB and uploads to a fixed maximum size.
- The program makes **no network requests** while it runs, with one exception that only happens when you click it: where
  the system cannot convert voice messages (the Linux app), **Install add-on** downloads ffmpeg from the publisher of
  `ffmpeg-static` on github.com. Only the exact files whose SHA-256 is written into `src/voice-tool.js` are accepted. Nothing
  about your data is sent. (Installing dependencies from source also uses the network: see below.)

The Electron window is additionally sandboxed: no Node.js in the page, context isolation, a private in-memory session,
all permission requests denied, navigation to anything but the local page blocked, all other requests cancelled.
Window, dialogs, drag and drop and these blocks are tried automatically on Linux; on macOS the window was started and used
with invented data. On some Linux systems (for example recent Ubuntu) the AppImage cannot use Chromium's sandbox and then
starts without it. Voice messages are decoded and encoded in a second, invisible window with the same restrictions.

## The browser version

The browser version (static files, no server code) runs the same program inside a Web Worker of your browser tab.

- **No upload, no storage.** The page's Content-Security-Policy is `default-src 'none'` with `connect-src 'none'`: the page and its
  worker cannot open any network connection, load third-party code or send beacons. There are no cookies, no `localStorage`, no
  analytics. Chats, the backup and the recovery key exist only in the memory of the tab. The exceptions: (1) since 0.7.0 the **new media, already encrypted** with their own file keys, are written to a temporary file in the browser's private file storage (OPFS) while the backup is made, so that large imports do not fill the memory; the file holds no keys, is deleted when the run ends or the page is wiped, and one left behind by a closed tab is deleted by the next visit (a Web Lock tells a leftover from one in use); (2) the debug log (at most 200
  lines: steps, counts, timings and error texts with file names, chat names and phone numbers replaced; no message text, key or file
  content) in the tab's `sessionStorage`, so that a report survives a reload; it is gone when the tab is closed or *Clear log* is pressed.
- **Wiping.** Locking, the idle timeout (15 minutes) and `wipe` overwrite the byte arrays of the virtual file system and forget the
  keys; closing the tab discards everything. JavaScript cannot guarantee that no copy remains in memory the browser still holds, and
  the browser may swap memory to disk: use full-disk encryption.
- **Saving.** The result is handed to you as a download (a ZIP, stored without compression because the content is encrypted) or,
  in Chrome/Edge, written into a folder you choose. Where it goes after that is up to your browser and your disk.
- **Trust in the site.** The hosted copy is at https://signal.dominicmoritz.com/importer/. The weak point of every web tool is that the server can change the code it sends. Open source, published
  hashes of every file (`BUILD-HASHES.txt`) and the option to build or serve it yourself reduce that; they do not remove it. If the
  host of the site is not someone you trust, do not type your recovery key there - use the desktop version offline.
- **Headers.** `X-Frame-Options: DENY` / `frame-ancestors 'none'` (no embedding), `nosniff`, no referrer, `Cross-Origin-*` isolation,
  HSTS. Style attributes are allowed inline (`style-src-attr 'unsafe-inline'`) because the interface sets them; scripts are not.
- **Not part of the program:** Signal's own validator (libsignal; used in the automated tests only; replaced by re-checking every new attachment; the output was compared with
  the desktop version in tests), voice conversion, the encrypted spool.

## Password-protected Telegram exports

The password is typed into the card (or given by `--export-password-file` / the `EXPORT_PASSWORD` variable, which is removed
from the environment after reading, or a hidden prompt). It is used once to derive two keys (PBKDF2-HMAC-SHA256 with the
export's own parameters); the password is not kept, the keys live only in memory and are overwritten when the card is
removed, the program is locked or closed. The export is decrypted part by part when it is read, every part is
authenticated before use (a changed or missing part is reported as damage), and no decrypted file is written to disk
by this program. A password you type is only as private as your computer: see "What it does not protect against".

## Password-protected Threema exports

A Threema export is a ZIP whose files are each encrypted with AES under the password you chose (the WinZip format, with a
signature per file that is checked before the content is used). The password is typed like the Telegram one. Unlike there,
it has to stay in memory while the export is open, because every file has its own key; it is overwritten when the card is
removed, the program is locked or closed. No decrypted copy is written to disk by this program. The strength of that
format depends on your password: a short one can be guessed by someone who gets the file.

## Untrusted input

Export files come from outside, so the ZIP reader is strict: names that would leave the export folder (`../`, absolute
paths, drive letters) are refused, encrypted entries and unknown compression methods are refused, every entry is
checked against its CRC and its declared size while it is read, a maximum number of entries, a maximum size per entry
and a compression-ratio limit stop ZIP bombs. Text is parsed as data and never executed. HTML pages from Telegram are read by a small parser that does not run scripts,
load anything or follow links.

## Dependencies and installation

- The program's only libraries at run time are `jpeg-js` (preview pictures) and, from source, the optional `ffmpeg-static`;
  the downloadable apps do not contain ffmpeg. `@signalapp/libsignal-client` is a development dependency of the automated
  tests only. `npm audit` may report advisories for packages of the build and test tools; they are not shipped.
- Electron and ffmpeg-static are pinned to exact versions, and `package-lock.json` pins every package with its hash.
  `ffmpeg-static` downloads a binary in its install script. If you prefer not to run that, install with
  `npm ci --ignore-scripts` and put your own `ffmpeg` on the `PATH` (or set `FFMPEG_PATH`); without ffmpeg voice
  messages stay Ogg/Opus. (The browser version converts them with the browser's own audio codecs and needs no ffmpeg.)
- Download releases only from this repository and compare against the source before running anything with your
  recovery key.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's *Report a vulnerability* (Security tab of the
repository) if it is available, or open an issue that only asks for a private contact and contains no details.
Never post real chats, backups or recovery keys, in any report.
