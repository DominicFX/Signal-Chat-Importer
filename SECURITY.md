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
- The program makes **no network requests** while it runs. (Installing dependencies does: see below.)

The Electron window is additionally sandboxed: no Node.js in the page, context isolation, a private in-memory session,
all permission requests denied, navigation to anything but the local page blocked, all other requests cancelled.
**This was written but could not be run in the development environment (Electron does not start there).** It is
unverified until someone runs `npm start`; please report problems.

## Password-protected Telegram exports

The password is typed into the card (or given by `--export-password-file` / the `EXPORT_PASSWORD` variable, which is removed
from the environment after reading, or a hidden prompt). It is used once to derive two keys (PBKDF2-HMAC-SHA256 with the
export's own parameters); the password is not kept, the keys live only in memory and are overwritten when the card is
removed, the program is locked or closed. The export is decrypted part by part when it is read, every part is
authenticated before use (a changed or missing part is reported as damage), and no decrypted file is written to disk
by this program. A password you type is only as private as your computer: see "What it does not protect against".

## Untrusted input

Export files come from outside, so the ZIP reader is strict: names that would leave the export folder (`../`, absolute
paths, drive letters) are refused, encrypted entries and unknown compression methods are refused, every entry is
checked against its CRC and its declared size while it is read, a maximum number of entries, a maximum size per entry
and a compression-ratio limit stop ZIP bombs. Text is parsed as data and never executed. HTML pages from Telegram are read by a small parser that does not run scripts,
load anything or follow links.

## Dependencies and installation

- Runtime dependency: `@signalapp/libsignal-client` only. `npm audit` currently reports advisories for packages that
  libsignal's *type definitions* depend on (`@signalapp/types` with `zod`, `uuid`, `semver`). They are not loaded at
  runtime (checked: importing libsignal loads none of them), and this program feeds them nothing. Fixing them means
  waiting for a libsignal release.
- Electron and ffmpeg-static are pinned to exact versions, and `package-lock.json` pins every package with its hash.
  `ffmpeg-static` downloads a binary in its install script. If you prefer not to run that, install with
  `npm ci --ignore-scripts` and put your own `ffmpeg` on the `PATH` (or set `FFMPEG_PATH`); without ffmpeg voice
  messages stay Ogg/Opus.
- Download releases only from this repository and compare against the source before running anything with your
  recovery key.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's *Report a vulnerability* (Security tab of the
repository) if it is available, or open an issue that only asks for a private contact and contains no details.
Never post real chats, backups or recovery keys, in any report.
