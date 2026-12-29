# Signal Chat Importer - import chats from other messengers into Signal

Signal has no built-in import from other messengers. This unofficial tool adds your chat history - today from
**WhatsApp** and **Telegram**, with more sources to come - to a **local Signal backup**, which you then restore in
Signal (8.30 or newer). Everything runs on your computer or in your browser - nothing is uploaded - and your original
backup is never modified.

Which exports are tested is listed under [Sources](#sources). **Yours is not read, or something goes wrong?** The importer
makes a [report without any chat content](CONTRIBUTING.md#report-a-problem-or-an-export-that-is-not-supported) - that is all it takes to add support.

*Deutsch: Chats aus WhatsApp, Telegram und weiteren Messengern in Signal importieren - siehe [Kurz auf Deutsch](#kurz-auf-deutsch).*

> **Status: 1.0.** The result passed Signal's own validation routine (libsignal, used in the automated
> tests only) and an independent cross-check of every attachment. A test backup with several imported chats (6,500+ messages, text in
> Latin, Cyrillic, Chinese and Arabic script, media, stickers, voice messages, calls, polls, a group, edited and deleted
> messages) was **restored in the Signal app on a test device and exported again by Signal: 6,531 of 6,536 messages came
> back field for field identical**, none were missing (the five differences are described below and were fixed or
> documented afterwards). Restoring a backup normally replaces the whole Signal state on that device. Signal's backup
> format is not officially documented and may change with any update.
>
> Unofficial. Not affiliated with, endorsed by, or sponsored by Signal, Meta (WhatsApp) or Telegram.

**Try it without installing anything: [https://signal.dominicmoritz.com/importer/](https://signal.dominicmoritz.com/importer/)** (the browser version, see below).

## Browser version

There is also a **browser version** that needs no installation: open [https://signal.dominicmoritz.com/importer/](https://signal.dominicmoritz.com/importer/), choose your Signal backup folder, type the
recovery key, add your chat exports, and download the finished backup as a ZIP (in Chrome and Edge it can also be written
straight into a folder). It is the same program as the desktop version, running inside your browser tab:
**nothing is uploaded** (the page's Content-Security-Policy forbids every network connection), nothing is stored
(no cookies, no local storage), and closing the tab - or the lock button / idle timeout - erases everything. The only thing kept across a reload
is a short **debug log** (see below), in the tab's `sessionStorage`, which is gone when the tab is closed.

**Something fails? Open `/importer/debug/`** (for example `https://signal.dominicmoritz.com/importer/debug/`): it is the same program, with a **debug report**
always visible (on the normal page it appears as soon as something fails). It lists the steps of the run with timings, every error with
its stack trace, and the browser's limits (memory, storage, features). If the tab was closed by the browser (for example for lack of
memory) the report after the reload says that the previous load ended without leaving the page. File names, chat names and phone numbers
are replaced; the report holds **no message text, no recovery key and no file content**. *Copy report* copies it for a bug report; nothing
is sent anywhere. The report is kept as at most 200 lines in the tab's `sessionStorage` until the tab is closed; *Clear log* removes it.

**More detail on the debug page only** (the normal page never asks for it): per export the messages by kind as read, how many were matched exactly,
paired by second or are new, what a chat held **before and after** (counts by kind) and at the end of the run, the time of each step, and
the **shape of lines that do not become a message** (system lines, left-out media, calls with a status text). A shape keeps WhatsApp's own
words from a fixed list and replaces everything else: a word by `a`, digits by `9`, sender names, numbers and links by `<S>`, `<N>` and
`<URL>`. Two boxes control this: *shapes* (on) and *sample lines* (off: a few real lines of that kind with the names replaced; read them before you
send the report). *Save as file* saves the report as a text file. The tests check that the detail holds no name, number or message text. Also **month by month** what became of each export (added, already there, skipped) and, for each written chat, the messages per month and a check for files that are in the chat twice or that the backup does not hold (counts only).

**The debug page also has tools** (they are not on the normal page): take **chats out** of the new backup (the chat, its messages and the
media files only those messages used are left out of the result) and protect the result with a **new recovery key**. A fresh random key is
suggested (64 characters a-z/0-9, from the browser's secure random numbers) with a *Copy* button and *Another suggestion*; it opens only
the new backup, never your real one, and it is neither stored nor sent. Together with *add chats* (step 2) this makes a trimmed copy you
can hand on for analysis together with its new key. The contact entries of removed chats stay in the backup (names and numbers; other
chats, groups and calls may refer to them) - remove them from your Signal account first if that matters. The original backup is never changed.

The copy at [https://signal.dominicmoritz.com](https://signal.dominicmoritz.com) is built from this repository (more Signal tools are planned there); the SHA-256 of every file it serves is
published at [https://signal.dominicmoritz.com/BUILD-HASHES.txt](https://signal.dominicmoritz.com/BUILD-HASHES.txt) so you can compare it with your own build (the files under `/importer/` must match; the site's start page is not part of this repository). The browser version consists of static files only (no server code). Build it with `npm ci && npm run build:web` (output in `dist-web/`) and serve
that folder with any static web server that sends the headers of `web/site/_headers` (they carry the strict
Content-Security-Policy: without them the page's no-network guarantee is not enforced). The page is then at `/importer/`.

What is different from the desktop version:

- Signal's own validator (libsignal) is not part of this program (it is AGPL-licensed native code and does not run in a browser). Instead every **new** attachment is decrypted
  again and compared, and the output of the browser version was checked against the desktop version and against libsignal in
  the automated tests (`test/web.test.js`, and by hand with a larger test backup).
- Voice messages are converted to AAC (`.m4a`) with the audio codecs of the browser itself (WebCodecs; nothing is downloaded), so
  Signal on iPhone can play them. This needs a browser that can encode AAC: Safari, and Chrome on Android and on most computers.
  Where it cannot (for example Firefox), the voice messages stay Ogg/Opus, which iOS probably cannot play, and the result says so;
  use the desktop version then. **Not yet verified on a phone**: the reading of the Ogg file, the packing into `.m4a` (checked with
  ffmpeg) and the call of the codecs are tested, but not the AAC encoder of a real iPhone or Android browser.
- The old media of your backup are only referenced (not loaded) and are copied into the ZIP when you save. A chosen or dropped export
  **ZIP** is read in place (not copied into memory); an export **folder**, the database file and the result are held in memory.
- **Memory is the limit, but less so since 0.7.0.** The new (already encrypted) media are written to a temporary file in the browser's own
  file storage (OPFS) while they are made, and the result is composed from slices of that file when you save, instead of keeping
  everything in memory. Measured in Chromium with an invented 419 MB export of 80 photos (whole browser, including the 419 MB of the
  export itself, which is held in memory): peak **1006 MB, down from 1371 MB** in 0.6.9; the part the import adds on top of the export went
  from about 880 MB to about 510 MB. **Big single files (16 MB and more) are encrypted and checked piece by piece since 0.7.2** (read
  from the ZIP in 4 MB pieces, stored or compressed, and written to the browser's disk as they are made), so a long video is never in memory
  whole. Measured with one invented 330 MB video: peak **980 MB for the whole browser, down from 2403 MB** (0.7.1). Before that, a single
  330 MB video made a real iPhone end the page (the debug report showed it stopped while reading that file: it took about five times its
  size in memory). This needs the browser's disk; without it, and for a dropped export *folder*, a big file is still read whole.
  **iPhone/Safari could not be tested here**; a tab that runs out of memory reloads by itself and everything
  entered is gone. The page warns when an export is larger than 250 MB. Where the browser has no OPFS (or it fails, for example the disk
  is full) the media stay in memory as before. A single file in the result must be smaller than 4 GiB (ZIP limit).
- **One ZIP.** The result is one ZIP by default (a link to tap is shown as well as the automatic download). Behind the folded line
  "Download as" you can still choose parts of about 500 MB, 1 GB or 2 GB; then unzip all parts into the same folder (the Signal backup
  folder is in part 1). How Safari on an iPhone copes with saving one very large ZIP has **not been tested**.
- No encrypted working folder setting (the temporary file in the browser's storage holds only media that are already encrypted with
  the backup's own file keys; it is deleted when the run ends, and a leftover from a closed tab is deleted at the next visit).
- **Trust:** you have to trust whoever serves the page, because a site could serve changed code. Mitigations: the source is open,
  `BUILD-HASHES.txt` lists the SHA-256 of every served file (compare it with your own `npm run build:web`), and you can build and
  open it locally. For the most sensitive data, use the desktop version offline.
- Tested: Chromium (Playwright, Linux) end to end. **Not tested:** Safari, Firefox, Windows/macOS browsers, mobile browsers, the
  real folder picker of Chrome/Edge (an in-page folder stood in for it). The largest run so far: a 29 MB backup plus a 131 MB export
  (6,400 messages, 311 media files) took about 20 seconds in headless Chromium and gave a valid 166 MB result; much larger backups are untested.

## FAQ

**Can I transfer my WhatsApp or Telegram chat history to Signal?**
Not with Signal itself. With this tool you can, through a local Signal backup.

**Is it only for WhatsApp, or only for iPhone?**
No. It is meant for chats from any messenger, on any phone. What it can read today depends on which exports have been
available to build and test it: see [Sources](#sources). WhatsApp exports from Android are not read yet. A report from the
importer is how an export gets added.

**Are photos, videos, voice messages and group chats included?**
Yes. A group must already exist in Signal before you make the backup. Voice messages are converted so Signal can
play them (the desktop version uses ffmpeg for this, the browser version the browser's own audio encoder where it has one).
A WhatsApp export holds no replies or reactions, so those cannot be transferred from it.

**Do I need to install something?**
No. The [browser version](#browser-version) works on a computer and on a phone. The desktop version needs Node.js.

**What happens to my data?**
The tool always writes a new backup and leaves your original one unchanged. Restoring a backup in Signal normally
replaces the whole Signal state on that device. See [SECURITY.md](SECURITY.md).

## Kurz auf Deutsch

Mit dem Signal Chat Importer kannst du **Chats aus anderen Messengern in Signal importieren** - heute aus WhatsApp und
Telegram, weitere sollen folgen: Chat exportieren, lokale Signal-Sicherung öffnen, Chats zuordnen, neue Sicherung in
Signal wiederherstellen. Alles läuft auf deinem Gerät, nichts wird hochgeladen. Das Projekt ist inoffiziell.
**Dein Export wird nicht erkannt?** Unten im Importer erstellst du einen Bericht ohne Chat-Inhalte und schickst ihn
als GitHub-Issue. Das Wiederherstellen ersetzt normalerweise den gesamten Signal-Stand auf dem Gerät.

## Sources

| Source | State |
|---|---|
| WhatsApp, iPhone export (ZIP with `_chat.txt`), **German** | works, tested with real exports |
| WhatsApp, iPhone export, English | best-effort strings, **untested** - samples welcome |
| WhatsApp, Android export | **not read yet** - a [report](CONTRIBUTING.md#report-a-problem-or-an-export-that-is-not-supported) is welcome |
| Telegram Desktop, "Export chat history" as **HTML**, with or without the export password, German | reads real exports of a bot chat, a two-person chat (texts only) and a small group chat; **little tested** (see below) |
| Telegram, other languages, JSON format | **untested** / not supported yet - samples welcome |
| More | see [CONTRIBUTING.md](CONTRIBUTING.md) - a source is one small file |

## Usage

Requires [Node.js](https://nodejs.org) 22 or newer.

```bash
npm install
npm start        # desktop window (Electron)
npm run ui       # alternatively: UI in your browser, the link is printed in the terminal
```

The first `npm start` downloads the Electron program files (a minute, internet needed). `npm install` may print "install scripts not yet covered by
allowScripts" (npm 11) for `esbuild` and `ffmpeg-static`; in a macOS test `ffmpeg-static` still came with its program. With `npm ci --ignore-scripts`
the ffmpeg program is missing and voice messages stay Ogg/Opus (the program then says so).

In the UI:

1. **Signal backup** - drop the `SignalBackups` folder (or a ZIP of it) on the window or paste its path, enter the
   recovery key, click *Open backup*.
2. **Chats to import** - drop one or **several** chat exports (ZIP files, or a folder containing several ZIPs). Every
   chat gets its own card where you choose:
   - **Add to an existing Signal chat** (with a search field for name or number; contacts that have no name, number or username at all are
     hidden until you search for them) or **Create a new chat** (name + phone number; if the backup already has a chat with that
     number you are told at once and can switch to that chat with one click),
   - which sender in the export is you.

   The tool **suggests** the target: a Signal contact with the **same phone number** (best), then the **same name**,
   then a **similar name** (shown as "please check"). Nothing is chosen for you blindly - you can always change it.
3. **Create the new backup** - choose an output folder and click *Create backup*.
   The result is a `SignalBackups` folder inside it; restore *that folder* in Signal.
   Restoring it in Signal normally **replaces the whole Signal state on that device** with the content of this backup.

**Several exports of the same chat** (for example backups made on different days, one of them missing a few days):
drop them all. Exports of the same person or group are recognized and get the same target, so they are **merged** into
one chat in time order and every message that is present in more than one export is imported only once.

**Group chats:** a group export can be added to an **existing Signal group** (a Signal group cannot be created from a
backup file - create it in Signal first and make a new backup). The tool suggests the group by name and asks you which
member of the Signal group each person in the export is (suggested by phone number or name).

**Telegram.** In Telegram Desktop: open the chat, menu, *Export chat history*, format *HTML* (the default), tick the media
you want. If the export is protected, Telegram shows a **password** when it is created; the card in this program asks for
that password and the export stays encrypted on disk and in memory except for the part being read (the password and the
derived keys are kept only while the export is open and are wiped when you remove the card, lock the program or quit).
A Telegram export carries **no phone numbers**, so a chat from Telegram is added to an existing Signal chat or you type
the number for a new one. Verified with one real export (a bot chat, German): texts with styles and links, a voice message,
an animated sticker (`.tgs`, imported as a file because Signal cannot show it), a GIF (as video), a location (as text with a
map link), a poll (as readable text), a file; and, from a normal two-person chat, plain texts in both directions
(14 messages, the sender and "me" were recognized); and, from a small group (one member who wrote), 7 photos (an album of
five and two with captions), a video sent as a file with a caption, bold / strikethrough / spoiler / monospace / italic, a
link, an edited and a pinned message and a poll with an explanation. The group was recognized from the "N members" line of the
page header and imported into an existing Signal group (a Signal group cannot be created from a backup file); "who am I" is
not written in a group export, so you choose it. Service lines ("group created", "video chat started/ended", "pinned a
message") are not imported. Underline and block quotes have no Signal equivalent and stay plain text. **Not verified** because the sample had none of them: photos and videos
in normal chats, replies (a real Signal reply when the answered message is part of the import, otherwise a short `↩` line in front of the text) and forwards (a `↪` line), calls, groups with several people who wrote (matching their members to Signal contacts), channels, exports in other Telegram languages, exports split into several `messages2.html` pages, the JSON format, and
restoring the result in the Signal app (the validation and attachment checks pass).

Before anything is written, each card shows a **preview**: how many messages are new and how many are
**duplicates** that already exist in the Signal chat (same sender, same second, same text/kind) and will be skipped.
Importing the same export twice, or overlapping exports, therefore does not create doubled messages.

Exports can be ZIP files, folders, or a **single chat `.txt` file** (a WhatsApp export without media); several files can be chosen at once. A `.txt` chosen together with its photos and videos counts as one export with those files as media.

**Updating chats you imported earlier.** Each chat card has a box *Update messages already in this chat* (on by default for
existing chats; command line: `--update`). A message that is already in the chat is then not only skipped: the program builds
it again from the export, and if it comes out differently than what is in the backup (for example a call that an older version
had read as a line of text, a different call outcome, text styles that were typed characters before, another file under the same
name) it **replaces** the old message; the preview shows how many ("Updated"). Which old message belongs to which line of the
export is decided by **sender and second** (so a message that was read differently is still found); different senders in the
same second are never paired, except a call, which may be an old text line of the other side. What stays from the old message:
its delivery/read state, its exact time (if it is the same second), the call id, timers, and extra parts of a text message
(quote, link preview, reactions). A message that has an **edit history** in Signal is left alone (preview: "Left alone").
Attachments: a file whose name (and size, when the name is unchanged) matches the one in the backup is **not read or
encrypted again**; the old file is kept. The old file of an attachment that was replaced stays in the backup's file folder.
Not verified in the real Signal app: how it shows a replaced message (checked with libsignal's validator and by reading the result back).

**What to import, and importing step by step.** Step 3 has a *What to import* box: text (messages, polls, deleted-message notes), calls,
photos, videos, voice messages and audio, stickers, files and contact cards. A kind that is unticked is left out completely (no
placeholder) and its files are **not even read**, which keeps the memory small: in the browser version, importing only the text of an invented
400 MB export peaked at about 495 MB instead of about 2.9 GB. Run the import again later on the new backup with more kinds ticked: what is
already in the chat is recognized (same sender, same second, same kind) and skipped, so nothing is doubled; tested for text first and
photos, videos and voice messages in a second run. The kind of a file is guessed from the source's flags and the file name, not from its content.
The command line has `--skip=video,audio` for the same. Two exports of the same chat (an older and a newer one, overlapping) can be imported
into the same Signal chat in one run or in two runs, in any order: the messages missing in one are added and the overlap is not doubled
(tested). For this both exports need the same "who am I" and time zone, and a message must be identical (a message that was edited
in between counts as a different one). An export "without media" names the file kind instead of attaching it ("Bild weggelassen"); such
placeholder lines are skipped with a warning (the exact phrases are from memory and **unverified** - samples welcome).

**Merging duplicate chats.** If one person ends up with two chats (for example one you imported as "name + number" and
the one Signal created when the person wrote to you), open the optional *Merge duplicate chats* card. It lists pairs it
found by the same phone number or the very same name (accents and case ignored, digits kept) - but only between a chat **without**
a Signal account (typically an imported one) and a chat **with** one, and only when the match is unique (two chats with the same name
are never guessed). The chat with the account is proposed as the one to keep; *Swap direction* turns it around. You can also pick any
two chats with one person yourself. Nothing is merged until you tick
the pair. The messages of the second chat move into the kept chat, messages that exist in both (same sender, same second,
same text/kind) are not doubled, and the emptied chat is removed from the new backup. A merge can also be combined with an
import in one run, and it always writes a new backup; the original is not changed. Limits: only chats with one person (no groups,
no *Note to Self*); the contact entry of the removed chat stays in the backup, and quotes or reactions inside moved messages still
point at it; two contacts with the same phone number cannot exist in one Signal backup (Signal's validator refuses that),
so a pair is only offered/accepted when the numbers differ. Merging is in the window and the browser version, not in the
command line. It was verified with libsignal's validator and automated tests (also in Chromium), **not** by restoring the result in the real Signal app.

Drag & drop of folders works in the desktop window (Electron). In a normal browser (`npm run ui`) the browser hides the
location of dropped folders, so paste the backup folder path instead; dropped **ZIP** exports work in both.

Command line. The recovery key is never taken as an argument (it would end up in your shell history and the process
list): the program asks for it with a hidden prompt, or reads it from `--key-file=<file>` or the `SIGNAL_KEY` variable.

```bash
node src/cli.js list   --backup=/path/to/SignalBackups
node src/cli.js import --backup=/path/to/SignalBackups --export=export.zip --chat=2 --out=/path/to/result
#   --no-voice            do not convert voice messages (no temporary plain file is written)
#   --work-dir=<folder>   where the voice conversion working file goes (for example an encrypted drive)
```

## Privacy and security

Your chats and the recovery key never leave your computer and are not stored by the program: ZIP exports are read in
place (nothing is unpacked to disk), the key only lives in memory, the output is created with owner-only permissions,
and the privacy panel (shield button) can lock the program, set an idle timeout, switch voice conversion off or move
the temporary files to an encrypted spool on a folder you choose. This cannot protect you from a computer that is
already compromised. Read [SECURITY.md](SECURITY.md) for exactly what is and is not covered.

The **report for the developer** is only made when you press the button, and nothing is sent by itself. It describes the chosen
files without their content (see [CONTRIBUTING.md](CONTRIBUTING.md)); what you type into its text field is included as written.
The replacing of personal data works by rules, not by understanding: read the report before you post it.

### Recovery key quirk

Signal's app displays some characters of the 64-character recovery key ambiguously:
**`=` stands for `0`, `#` stands for `o`.** Enter the key exactly as shown; The importer converts it.

## What is transferred

Verified = the generated backup was restored in the Signal app and Signal's own re-export of it contained the message
again with the same type and content. "Validated" = accepted by libsignal's validator and structurally identical to a
message Signal itself created, but not restored in the app yet.

| In the export | In Signal | State |
|---|---|---|
| Text messages (also multi-line) | normal messages with the correct direction and time | verified |
| Photos, videos, documents, ZIPs | attachments (type detected from content, not from the extension) | verified |
| WhatsApp pictures and videos sent in HD (the export lists a normal and an HD file) | one message with the HD file; the smaller copy is left out only when it shows the same content | checked with a real export, not restored in the app yet |
| Stickers | sticker messages with a pseudo pack (or plain images with the *Stickers* option) | verified (as sticker messages) |
| Voice messages (Ogg/Opus) | converted to AAC/`.m4a` with ffmpeg and flagged as voice message | verified |
| Calls | entries in the call history: type (voice/video), direction and outcome. **No duration** - neither WhatsApp exports nor Signal's backup format contain one | verified |
| "This message was deleted" | deleted-message placeholder | verified |
| Text formatting `*bold*` `_italic_` `~strike~` `` `code` `` ```` ```mono``` ```` | Signal text styles (bold, italic, strikethrough, monospace) instead of the typed characters; read from a Signal message that contains every style | verified |
| Edited messages | the text; WhatsApp's note "<This message was edited.>" is removed (Signal would need the earlier versions to show "edited") | verified (as a normal text message) |
| Group chats | messages of the group, each from the matching Signal group member | verified |
| Shared contacts (`.vcf`) | Signal contact card: name, phone numbers, e-mail addresses, organization. A file with several cards becomes one message per card (Signal restores only one card per message and merged them into one) | verified |
| Polls | native Signal poll if it has 2-10 options and **no votes**; otherwise the poll stays readable text (Signal polls hold at most 10 options and need to know *who* voted, which the export does not say) | verified |
| Locations | text with the place name, address and map link (Signal has no location message) | as text |

Not in the export, therefore **not transferable**: replies/quotes of WhatsApp (its export does not say what was answered; Telegram's does), the
"forwarded" mark, reactions, read receipts, call duration. Not transferred yet: link preview cards, postal addresses
and photos of contact cards, group events ("X added Y", group icon changes), creating new Signal groups, empty messages.
Text that was already imported with the typed characters (`*bold*`) is recognized as the same message and not changed.
The encryption notice that WhatsApp writes at the top of every exported chat is not imported (it is not a message).

Calls: an unanswered call is stored as *missed* in both directions - that is how Signal itself records it. "Beendet"
(ended) is treated as a connected call; this is an assumption, the export does not say more.

**New chats:** a chat created this way is a contact with a name and a phone number that is marked as *not registered* (no Signal account data).
After restoring, Signal kept these chats with their names and phone numbers (seen in its re-export); how exactly the
app displays such a contact is **not verified visually**.

Two things Signal changed when it restored the test backup: it cuts a text at the first NUL character (an invented test
string; WhatsApp does not produce NUL, and the importer now removes it so the rest of the text is kept), and it keeps
only one contact card per message (see the table).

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
  Without it they stay Ogg/Opus, which iOS probably cannot play. Converting needs one short-lived plain working file:
  in the folder you choose (`--work-dir`), otherwise on a RAM disk where the system has one (Linux: `/dev/shm`), otherwise in the
  system's temp folder (macOS has no RAM disk, so it is the temp folder there; the interface says "system folder"). The file is overwritten
  before it is deleted, which on APFS and on SSDs does not guarantee that nothing remains; switch conversion off to avoid the file.
- Telegram: reactions (a heart under a message, ...) are **not imported**: the export lists only the emoji and a count, not
  who reacted, so they cannot be placed correctly; the program reports how many were skipped.
- Telegram: the export is read from Telegram Desktop's HTML output only. The viewer encryption ("TGX1") is implemented from
  the export's own viewer script; other Telegram versions may use something different and would be reported as damaged.
  Animated stickers (`.tgs`) are files, not Signal stickers. Dates are read as local time (Telegram writes none) - set the
  time zone to where the export was made. A forwarded message shows the original sender only as a `↪` line. A reply to a message that is part of the
  same import becomes a real Signal reply (a quote); a reply to a message that is not in the import keeps a `↩` line.
- Call outcomes are derived from the status text of the export; only the German texts seen so far are known
  ("Keine Antwort", "Beendet", "Auf einem anderen Gerät entgegengenommen"). Others are reported as warnings.
- Style positions count UTF-16 code units (like Signal's own apps do, as far as I know); the Signal sample had only plain
  ASCII text, so emoji before a formatted word are unverified.
- Group events other than the three seen so far ("You created the group", "changed the group icon", "changed the description")
  may be imported as text lines - the export format for them is guessed.
- Merging duplicate chats: not restored in the real Signal app; the removed chat's contact stays, and quotes/reactions in moved messages keep pointing at it. If the person later joins Signal with the same number, whether Signal links the new account to an imported number-only chat is **untested**.
- Name suggestions are only hints: first names or similar names can belong to different people. Check before importing.
- The Electron desktop window: on macOS (Apple Silicon, `npm start`) it was started and used with invented data. **Not tested:**
  dragging a folder onto the window, the "Browse..." dialogs, a built `.app` (there is none; Gatekeeper would
  probably warn about an unsigned one) and the window's hardening (sandbox, blocked navigation and permissions) beyond starting it.
  Please report problems.
- The security measures were tested on Linux (automated tests plus an end-to-end check that no plaintext of a
  test chat is left in the temp folders) and, with invented data, on macOS (no leftovers in the temp folder or in the application folder
  after the runs). Windows is unverified.
- **Memory (desktop and command line).** The new, already encrypted media are kept in memory until the result is written (the browser version
  spools them to the browser's disk). A test on macOS with invented data: a 300 MB video in a 20,000-message export peaked at 2.5 GB,
  a 1 GB video at 5.6 GB (`time -l`). Plan for several times the size of your biggest video; a 2 GB video on a computer with 16 GB is
  likely to be a problem (extrapolated, not measured).
- **Same time zone for repeated imports.** Messages are recognized as already imported by sender and second. An import of the same chat with
  another time zone shifts every time, so the overlap is not recognized and messages are doubled. The program does not warn about this.
- **Placeholder words at the end of a text.** An export without media writes "Bild weggelassen" (and the like) after a caption. The rule that removes it
  cannot tell it from a normal text that ends with the same words ("Ich habe das Bild weggelassen" becomes "Ich habe das"). The phrases come
  from memory (see above).
- **System lines that contain ": ".** A system line without a sender that holds a colon and a space (for example a changed group name
  "Urlaub: Spanien") is read as a message from a sender named by the words before it. That can confuse the automatic "me" detection;
  choose "me" yourself if the card does not offer the right name.
- Built against libsignal 0.109.3 and Signal 8.30. See [CHANGELOG.md](CHANGELOG.md) for what changed between versions.

## How it works

- `src/sources/` - one parser per messenger, all producing the same normalized message list
- `src/backup.js` - key derivation, decryption/encryption of `main`; `src/validate.js` - optional external validator (`SCI_VALIDATOR`)
- `src/zipfs.js` - reads ZIP exports in place with limits; `src/scratch.js` - encrypted temporary storage
- `src/tgx.js` - Telegram's password-protected export container; `src/html.js` - small tolerant HTML reader; `src/sources/telegram.js` - the Telegram source
- `src/importer.js`, `src/media.js` - builds Signal messages, encrypted attachments, new chats and the duplicate check
- `src/matching.js` - suggests the target chat / group / group member (phone number, name) and pairs of duplicate chats
- `src/merge.js` - moves the messages of one chat into another (merging duplicate chats)
- `src/format.js` - WhatsApp markup -> Signal text styles; `src/vcard.js`, `src/bodies.js` - contact cards and polls
- `src/pipeline.js` - imports several chats into one new snapshot; `src/exports.js` describes an export for the UI
- `src/verify.js` - decrypts every written attachment again and compares hashes
- `src/api.js` - all calls of the user interface (used by the local server and by the browser version alike)
- `src/server.js` + `ui/`, `electron/` - local UI (bound to `127.0.0.1`, one-time start link, session cookie, CSP)
- `web/`, `scripts/build-web.mjs` - the browser version: a Web Worker runs the same code with small browser replacements for
  Node's `fs`, `crypto` and `zlib` (`web/shims/`), `web/main.js` connects the page, `web/site/_headers` holds the security headers

Run the tests with `npm test` (the test data are invented; the Telegram tests build their own protected exports). Never commit real chats, backups or keys (see `.gitignore`).

## License

[MIT](LICENSE), Copyright (c) 2026 Dominic M. Müller. You may use, change and pass on the program, also commercially, as long as the
copyright notice and the license text stay in every copy or substantial part of it.

Versions up to and including 0.9.x were published under AGPL-3.0-only and stay under that license for those who received them.
From 0.10.0 on, the program is MIT and **does not contain or load libsignal**
([libsignal](https://github.com/signalapp/libsignal) is AGPL-3.0). It is only a development dependency of the automated tests,
which validate the finished backups with it. If you have libsignal yourself, you can plug a validator in with the environment
variable `SCI_VALIDATOR` (a module exporting `validateMain(mainBuf, keys)`; see `src/validate.js` and `test/helpers/libsignal.js`).
Without it the finished files are still decrypted again and compared. Notices of bundled packages: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
