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

In the UI:

1. **Signal backup** - drop the `SignalBackups` folder (or a ZIP of it) on the window or paste its path, enter the
   recovery key, click *Open backup*.
2. **Chats to import** - drop one or **several** chat exports (ZIP files, or a folder containing several ZIPs). Every
   chat gets its own card where you choose:
   - **Add to an existing Signal chat** or **Create a new chat** (name + phone number),
   - which sender in the export is you.

   The tool **suggests** the target: a Signal contact with the **same phone number** (best), then the **same name**,
   then a **similar name** (shown as "please check"). Nothing is chosen for you blindly - you can always change it.
3. **Create the new backup** - choose an output folder and click *Create backup*.
   The result is a `SignalBackups` folder inside it; restore *that folder* in Signal.

**Several exports of the same chat** (for example backups made on different days, one of them missing a few days):
drop them all. Exports of the same person or group are recognized and get the same target, so they are **merged** into
one chat in time order and every message that is present in more than one export is imported only once.

**Group chats:** a group export can be added to an **existing Signal group** (a Signal group cannot be created from a
backup file - create it in Signal first and make a new backup). The tool suggests the group by name and asks you which
member of the Signal group each person in the export is (suggested by phone number or name).

Before anything is written, each card shows a **preview**: how many messages are new and how many are
**duplicates** that already exist in the Signal chat (same sender, same second, same text/kind) and will be skipped.
Importing the same export twice, or overlapping exports, therefore does not create doubled messages.

Drag & drop of folders works in the desktop window (Electron). In a normal browser (`npm run ui`) the browser hides the
location of dropped folders, so paste the backup folder path instead; dropped **ZIP** exports work in both.

Command line (the key goes in an environment variable so it does not end up in your shell history):

```bash
SIGNAL_KEY="..." node src/cli.js list   --backup=/path/to/SignalBackups
SIGNAL_KEY="..." node src/cli.js import --backup=/path/to/SignalBackups --export=export.zip --chat=2 --out=/path/to/result
```

### Recovery key quirk

Signal's app displays some characters of the 64-character recovery key ambiguously:
**`=` stands for `0`, `#` stands for `o`.** Enter the key exactly as shown; The importer converts it.

## What is transferred

Verified = the generated backup was restored in the Signal app and Signal's own re-export of it contained the message
again with the same type. "Validated" = accepted by libsignal's validator and structurally identical to a message
Signal itself created, but not restored in the app yet.

| In the export | In Signal | State |
|---|---|---|
| Text messages (also multi-line) | normal messages with the correct direction and time | verified |
| Photos, videos, documents, ZIPs | attachments (type detected from content, not from the extension) | verified |
| Stickers | sticker messages with a pseudo pack (or plain images with the *Stickers* option) | verified (as sticker messages) |
| Voice messages (Ogg/Opus) | converted to AAC/`.m4a` with ffmpeg and flagged as voice message | verified |
| Calls | entries in the call history: type (voice/video), direction and outcome. **No duration** - neither WhatsApp exports nor Signal's backup format contain one | verified |
| "This message was deleted" | deleted-message placeholder | verified |
| Text formatting `*bold*` `_italic_` `~strike~` `` `code` `` ```` ```mono``` ```` | Signal text styles (bold, italic, strikethrough, monospace) instead of the typed characters; read from a Signal message that contains every style | validated |
| Edited messages | the text; WhatsApp's note "<This message was edited.>" is removed (Signal would need the earlier versions to show "edited") | validated |
| Group chats | messages of the group, each from the matching Signal group member | validated |
| Shared contacts (`.vcf`) | Signal contact card: name, phone numbers, e-mail addresses, organization | validated |
| Polls | native Signal poll if it has 2-10 options and **no votes**; otherwise the poll stays readable text (Signal polls hold at most 10 options and need to know *who* voted, which the export does not say) | validated |
| Locations | text with the place name, address and map link (Signal has no location message) | as text |

Not in the export, therefore **not transferable**: replies/quotes (the export contains only the reply text), the
"forwarded" mark, reactions, read receipts, call duration. Not transferred yet: link preview cards, postal addresses
and photos of contact cards, group events ("X added Y", group icon changes), creating new Signal groups, empty messages.
Text that was already imported with the typed characters (`*bold*`) is recognized as the same message and not changed.
The encryption notice that WhatsApp writes at the top of every exported chat is not imported (it is not a message).

Calls: an unanswered call is stored as *missed* in both directions - that is how Signal itself records it. "Beendet"
(ended) is treated as a connected call; this is an assumption, the export does not say more.

**New chats:** a chat created this way is a contact with only a name and a phone number (no Signal account data).
The backup passes libsignal's validation, but how the Signal app displays such a contact after restoring is
**unverified**.

## Languages, scripts and time zone

- **Interface languages** (flag button at the top): English, Chinese (Simplified), Hindi, Spanish, Arabic, French, Bengali,
  Portuguese (Brazil), Russian, Urdu and German - the ten most spoken languages by total speakers (the exact ranking
  differs between sources) plus German. Arabic and Urdu switch the page to right-to-left. The translations were written by
  an AI model and **have not been reviewed by native speakers** - corrections are welcome. Warnings about individual
  attachments and the less common error messages are still shown in English.
- **Chat text in any script:** Russian, Chinese, Japanese, Korean, Arabic, Hebrew, Persian/Urdu (including zero-width
  non-joiners), Hindi, Bengali, Thai, emoji (skin tones, families, flags), rarely used characters outside the Basic
  Multilingual Plane and decomposed accents are carried over unchanged. This is covered by automated tests with invented
  texts (import, encryption, decryption, duplicate detection) and was checked end to end with Signal's validator.
  Names in any script are recognized when suggesting a Signal chat, phone numbers typed with Arabic-Indic, Persian,
  Devanagari, Bengali or full-width digits are understood, and attachment file names in any script are found even if the
  ZIP stores them in a different Unicode normalization. Invisible direction marks (left-to-right / right-to-left marks)
  that WhatsApp adds are removed from the text.
  **What this does not cover:** the *language of the WhatsApp export itself*. Only German is verified and English is a
  guess; a phone whose WhatsApp is set to Russian, Chinese, Arabic ... writes the dates, "attachment" tags and system lines
  in that language, and the program cannot read those exports yet. Sample exports are welcome.
- **Time zone** (clock button at the top): WhatsApp exports carry no time zone. The default is the time zone of your
  computer; pick another one (any IANA name, searchable) if the phone was elsewhere when the chat took place. It decides
  at what time every message appears in Signal and which messages are recognized as duplicates. The choice is remembered
  in the desktop app; with `--tz` on the command line the default is `Europe/Berlin`.

## Known limitations

- Whether WhatsApp formats `*bold*` when it is written directly next to Chinese or Japanese characters (no spaces) is not
  known to me; the same rule as for other scripts is used (no formatting inside a word), so such text stays as typed.
- Voice messages need ffmpeg (installed via `ffmpeg-static`, otherwise `ffmpeg` must be on your `PATH`).
  Without it they stay Ogg/Opus, which iOS probably cannot play.
- Call outcomes are derived from the status text of the export; only the German texts seen so far are known
  ("Keine Antwort", "Beendet", "Auf einem anderen Gerät entgegengenommen"). Others are reported as warnings.
- Style positions count UTF-16 code units (like Signal's own apps do, as far as I know); the Signal sample had only plain
  ASCII text, so emoji before a formatted word are unverified.
- Group events other than the three seen so far ("You created the group", "changed the group icon", "changed the description")
  may be imported as text lines - the export format for them is guessed.
- Name suggestions are only hints: first names or similar names can belong to different people. Check before importing.
- The Electron desktop window could not be tested in the development environment (the UI itself was tested in a
  browser, including drag & drop of ZIP exports). Please report problems.
- Built against libsignal 0.109.3 and Signal 8.30.

## How it works

- `src/sources/` - one parser per messenger, all producing the same normalized message list
- `src/backup.js` - key derivation, decryption/encryption of `main`, validation with libsignal
- `src/importer.js`, `src/media.js` - builds Signal messages, encrypted attachments, new chats and the duplicate check
- `src/matching.js` - suggests the target chat / group / group member (phone number, name)
- `src/format.js` - WhatsApp markup -> Signal text styles; `src/vcard.js`, `src/bodies.js` - contact cards and polls
- `src/pipeline.js` - imports several chats into one new snapshot; `src/exports.js` describes an export for the UI
- `src/verify.js` - decrypts every written attachment again and compares hashes
- `src/server.js` + `ui/`, `electron/` - local UI (bound to `127.0.0.1`, random token)

Run the tests with `npm test`. Never commit real chats, backups or keys (see `.gitignore`).

## License

[AGPL-3.0-only](LICENSE). Signal Chat Importer builds on [libsignal](https://github.com/signalapp/libsignal), which is
licensed under the AGPL-3.0 as well.
