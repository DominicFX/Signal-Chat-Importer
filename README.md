# Signal Chat Importer - import chats from other messengers into Signal

**Take your chat history with you: from WhatsApp, Telegram, Threema and other messengers into Signal.**

Signal has no import of its own. This free, open-source tool adds your old chats to a local Signal backup, which you then
restore in Signal. It runs in your browser, on a phone or a computer. Nothing is uploaded.

## ➜ [Open the importer](https://signal.dominicmoritz.com/importer/)

*Deutsch: [Kurz auf Deutsch](#kurz-auf-deutsch)*

| 1. Open your Signal backup | 2. Add your chats | 3. Get the new backup |
|:---:|:---:|:---:|
| <img src="docs/images/step-1.png" width="250" alt="Step 1: choose the backup folder and enter the recovery key"> | <img src="docs/images/step-2.png" width="250" alt="Step 2: match each exported chat with a Signal chat"> | <img src="docs/images/step-3.png" width="250" alt="Step 3: create the backup and download it"> |

## What comes across

Messages with their dates, photos and videos, voice messages, documents, stickers, calls, contact cards, polls, and groups
that already exist in Signal. A WhatsApp export holds no replies, reactions or read receipts, so those cannot be moved.
The Threema export holds no reactions or read receipts; its quoted replies are turned into Signal replies.

## How to do it

1. In Signal open **Settings → Backups → On-Device Backups**, turn it on and note the recovery key.
2. Export your chat in the other messenger, with media.
3. Open the importer, choose backup and export, say which Signal chat it belongs to, and download the new backup.
4. Install Signal again, tap **Restore or Transfer**, choose **On-Device Backup** and pick the new folder.

> Restoring replaces the Signal data on that device with the content of the backup, so make the backup right before you
> start: messages that arrive later are not in it. Your original backup is never changed.

## Works with

| From | State |
|---|---|
| WhatsApp on iPhone, German | ✅ used with real chats on an iPhone |
| Telegram Desktop, HTML export, German | ✅ used with a few small real exports |
| Threema on iPhone, "Export chat", German | 🧪 new: checked with one small real export |
| WhatsApp on iPhone, English; Threema on iPhone, English | 🧪 built, samples welcome |
| WhatsApp on Android, Threema on Android, other export languages | ⏳ not yet |

The importer side is tried with Signal on iPhone. Signal on Android uses the same kind of local backup, but restoring there
has not been tried yet - tell us how it goes.

**Your export is not recognized, or something fails?** The button at the bottom of the importer makes a
[report without any chat content](CONTRIBUTING.md#report-a-problem-or-an-export-that-is-not-supported). That is all it takes
to get support added.

## Private by design

- Everything happens on your device. The web page is not allowed to open any network connection.
- Your recovery key and chats are not stored. Closing the tab erases them.
- The original backup is never modified; you always get a new one.
- The code is open: read it, build it, run it yourself. See [SECURITY.md](SECURITY.md) for what is and is not covered.

## Questions

**Do I need to install something?** No. For very large backups there are also apps for computers (see below).

**Which Signal version?** 8.30 or newer.

**How big can it be?** A real import with a result of about 1.4 GB worked in Safari on an iPhone. If the tab reloads by
itself, the phone ran out of memory: use a computer.

## Apps for computers

Download from the **[latest release](https://github.com/DominicFX/Signal-Chat-Importer/releases/latest)**:

| System | File | First start |
|---|---|---|
| Windows 11 | `...-win-x64.exe` | "Windows protected your PC": **More info → Run anyway** |
| macOS | `...-mac-arm64.dmg` (Apple chip) or `...-mac-x64.dmg` (Intel) | If macOS refuses: **System Settings → Privacy & Security → Open Anyway** |
| Linux | `...-linux-x86_64.AppImage` | Allow it to run as a program. If nothing opens, install FUSE 2 (Ubuntu: `sudo apt install libfuse2t64`) |

The apps are not signed with a paid certificate, hence the warnings. They are new: please report what does not work on your
system. On Linux, voice messages need an add-on (ffmpeg), which the app offers to install with one click.

On **Android and GrapheneOS** use the web page. If the browser cannot choose the backup folder, pack it into a ZIP and use
**Choose a ZIP**. GrapheneOS's browser switches JavaScript acceleration off, which makes the import about 30 times slower:
allow it for the site first (the page reminds you). Not tried on such a phone yet.

From source and on the command line: **[docs/DETAILS.md](docs/DETAILS.md)**.

## Kurz auf Deutsch

Mit dem Signal Chat Importer **ziehst du deine Chats aus WhatsApp, Telegram, Threema und weiteren Messengern nach Signal um**:
Backup in Signal anlegen, Chat exportieren, beides im [Importer](https://signal.dominicmoritz.com/importer/) auswählen,
neues Backup herunterladen und in Signal wiederherstellen. Alles läuft auf deinem Gerät, nichts wird hochgeladen. Das
Wiederherstellen ersetzt die Signal-Daten auf dem Gerät durch den Inhalt des Backups.

## More

[Details](docs/DETAILS.md) · [Security](SECURITY.md) · [Add a messenger or report a problem](CONTRIBUTING.md) · [Help wanted](HELP-WANTED.md) ·
[Changelog](CHANGELOG.md)

Unofficial. Not affiliated with, endorsed by, or sponsored by Signal, Meta (WhatsApp), Telegram or Threema.

[MIT license](LICENSE), Copyright (c) 2026 Dominic M. Müller.
