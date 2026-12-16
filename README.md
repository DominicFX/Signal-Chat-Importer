# Signal Chat Importer

Move chats from other messengers into a **local Signal backup**. Signal Chat Importer reads an export of your old chat
(currently WhatsApp on iPhone), inserts the messages and media into an existing Signal chat, and writes a new
backup folder that you can restore in Signal (8.30 or newer). Everything runs on your computer - nothing is uploaded -
and your original backup is never modified.

> **Status: early and experimental.** The result passes Signal's own validation routine (libsignal) and an
> independent cross-check of every attachment, but it has **not yet been confirmed by restoring it in the Signal app**.
> Always test with a spare device or test account first: restoring a backup normally replaces the whole Signal state
> on that device. Signal's backup format is not officially documented and may change with any update.
>
> Unofficial. Not affiliated with, endorsed by, or sponsored by Signal, Meta (WhatsApp) or Telegram.

## Sources

| Source | State |
|---|---|
| WhatsApp, iPhone export (ZIP with `_chat.txt`), **German** | works, tested with real exports |
| WhatsApp, iPhone export, English | best-effort strings, **untested** - samples welcome |
| Telegram (Telegram Desktop "Export chat history", JSON) | planned |
| More | see [CONTRIBUTING.md](CONTRIBUTING.md) - a source is one small file |

## Usage

Requires [Node.js](https://nodejs.org) 22 or newer.

```bash
npm install
npm start        # desktop window (Electron)
npm run ui       # alternatively: UI in your browser, the link is printed in the terminal
```

In the UI: pick the Signal backup folder and enter the recovery key → choose the target chat → pick the chat
export → check "Who are you in this chat?" → choose an output folder → **Insert chat**.
The result is a `SignalBackups` folder inside your output folder; restore *that folder* in Signal.

Command line (the key goes in an environment variable so it does not end up in your shell history):

```bash
SIGNAL_KEY="..." node src/cli.js list   --backup=/path/to/SignalBackups
SIGNAL_KEY="..." node src/cli.js import --backup=/path/to/SignalBackups --export=export.zip --chat=2 --out=/path/to/result
```

### Recovery key quirk

Signal's app displays some characters of the 64-character recovery key ambiguously:
**`=` stands for `0`, `#` stands for `o`.** Enter the key exactly as shown; The importer converts it.

## What is transferred

| In the export | In Signal |
|---|---|
| Text messages (also multi-line) | normal messages with the correct direction and time |
| Photos, videos, documents, ZIPs | attachments (type detected from content, not from the extension) |
| Stickers | sticker messages with a pseudo pack (**unverified in the app**); option `stickers: 'image'` imports them as plain images |
| Voice messages (Ogg/Opus) | converted to AAC/`.m4a` with ffmpeg - like Signal's own voice notes - and flagged as voice message |
| Calls | entries in the call history (without duration - exports do not contain it) |
| "This message was deleted" | deleted-message placeholder |

Not transferred: group chats, reactions, replies/quotes, locations and contacts without a file in the export,
empty messages. Importing the same chat twice is detected and skipped.

## Known limitations

- Timestamps in most exports have no time zone. The default is `Europe/Berlin`; change it in the UI/`--tz`.
- Voice messages need ffmpeg (installed via `ffmpeg-static`, otherwise `ffmpeg` must be on your `PATH`).
  Without it they stay Ogg/Opus, which iOS probably cannot play.
- The mapping of call outcomes (accepted / not accepted / missed) is an assumption derived from test data.
- Built against libsignal 0.109.3 and Signal 8.30.

## How it works

- `src/sources/` - one parser per messenger, all producing the same normalized message list
- `src/backup.js` - key derivation, decryption/encryption of `main`, validation with libsignal
- `src/importer.js`, `src/media.js` - builds Signal messages and encrypted attachments
- `src/verify.js` - decrypts every written attachment again and compares hashes
- `src/server.js` + `ui/`, `electron/main.js` - local UI (bound to `127.0.0.1`, random token)

Run the tests with `npm test`. Never commit real chats, backups or keys (see `.gitignore`).

## License

[AGPL-3.0-only](LICENSE). Signal Chat Importer builds on [libsignal](https://github.com/signalapp/libsignal), which is
licensed under the AGPL-3.0 as well.
