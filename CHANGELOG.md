# Changelog

## 1.4.0

- **Threema (iPhone):** the password-protected chat export ("Export chat") can be imported: texts, pictures, voice
  messages, files, calls, replies, group chats. Checked with one small real export (German); other people's messages,
  replies and calls follow the app's source code and are not yet tried with real files. The Android app is not read yet.
- ZIP files with AES encryption can be read, in the program and in the browser.

## 1.3.1

- **Much faster reading of chat exports:** times are converted with one formatter per time zone instead of a new one for
  every time. Reading and preview of 20,000 invented messages: 12.0 s before, 0.9 s now (desktop engine, on a computer;
  browser: 6.1 s before, 0.6 s now). The resulting times are unchanged.

## 1.3.0

- **Apps to download** for Windows, macOS and Linux, built by a GitHub workflow. ffmpeg is not included.
- **Voice messages** in the apps are converted with the system's own encoder where there is one; otherwise the app offers
  the ffmpeg add-on: one click, fixed checksum, from its publisher. Step 3 says so when it matters.
- **Browser version:** *Choose a ZIP* for the backup (useful on Android). A zipped backup is no longer unpacked into memory.
- The page warns when the browser runs JavaScript without its accelerator (GrapheneOS, iPhone Lockdown Mode): the
  import then takes about 30 times as long (measured in Chromium on a computer).
- Fixed: `jpeg-js` was listed as a development tool only; a package without development tools would not have started.

## 1.2.0

- **Guided steps:** only the current step is open, finished steps fold up, and each step has a short "how do I get this" help.
- **Restore instructions corrected** (all languages): a local backup is restored by installing Signal again and choosing "Restore or Transfer", not from Signal's settings.
- Fixed in the desktop version: choosing the output folder with "Browse..." left "Create backup" greyed out.
- The content filter ("What to import?") moved next to the chats; merging duplicate chats moved below them and folds up.
- New, short README with screenshots; the technical details moved to `docs/DETAILS.md`.

## 1.1.1

- Merging two chats: two different messages of one sender at exactly the same millisecond now get two times. Signal on Android keeps only one message per chat, sender and time and would refuse to restore such a backup (found by reading Signal-Android 8.39.5; not tried on a device).

## 1.1.0

- **Report for the developer**, on the normal page: choose any file that is not read or goes wrong, say what happened, and get one text that describes how the files are built - never what they say - together with warnings, device and log. Copy it, save it, or open a GitHub issue (issue form included). It replaces the error box that used to appear on the normal page; the debug page is unchanged.
- The project is described as what it is: an importer for chats from other messengers (WhatsApp and Telegram today), not an iPhone tool. Which exports are tested is listed separately.

## 1.0.2

- Easier to find: new README title and introduction, a FAQ and a short German section; a descriptive title and description for the importer page, a landing page with a short guide (English and German) and a sitemap.
- The advice to try it on a test account or test device first is gone (interface in all 11 languages, landing page). The restore hint now states that restoring normally replaces the Signal data on that device.

## 1.0.1

A test of 1.0.0 on macOS (Apple Silicon, Node 26, invented data) found these. Every fix has a test that fails without it.

- **The original backup is never written to.** An output folder that was the backup folder, its parent or a folder inside it (also through a symlink) made the program write a second snapshot and new media files into the original. It now stops before any work with a message in all 11 languages.
- **`npm run ui` starts when the path has a space, an umlaut or a symlink.** It used to start nothing and say nothing (the check of "was this file started directly" compared a percent-encoded URL with the path as typed). `npm start` was not affected.
- **A card that looked like a group chat turns into a one-to-one chat when you choose who "me" is.** If "me" could not be told from the export, both senders counted as partners and the card said "group chat" and stayed so; the import was blocked. The settings answer now carries group status, title and the suggested chat, and the card takes them over.
- **Command line:** `--chat` without a value no longer writes into chat 1 (Note to Self), and `--chat=abc` or any option that needs a value without one say so. A missing backup folder, a file instead of a folder, a missing export or key file and a missing working folder give a plain message instead of a Node error. The arguments are checked before the recovery key is asked for.
- **Path fields (interface):** quotes around a path, spaces at the ends and a leading `~` are understood; a relative path is refused with a message (it would depend on where the program was started; the Finder starts it in "/").
- **A symlink inside an export folder that points out of it is not read** as an attachment (a file outside the folder could be imported this way). A link that stays inside the folder still works.
- **Empty attachments (0 bytes)** are left out with a warning, in the preview as in the import.
- **A name for "me" that is not a sender of the export** (command line `--me=...`) now gives a warning; before, every message silently counted as received.
- **Impossible dates or times in a header line** (31.02.26, 24:00:00, 00.00.26) no longer shift silently to another day: such a line is taken as part of the message before, with a warning.
- **Test:** the Unicode file name test no longer assumes Linux behaviour (macOS finds a file under both spellings of an umlaut), so `npm test` passes on macOS.
- **Documentation:** the working file of the voice conversion lives in the system temp folder on macOS (no RAM disk there); macOS is now described as tested with invented data, Windows as unverified; the first `npm start` downloads Electron; npm 11 prints a notice for the install scripts of `esbuild` and `ffmpeg-static`.

Found and **not changed** (they are in the README under known limitations):
- Memory of the desktop and command line version with very big videos (measured: 300 MB video 2.5 GB, 1 GB video 5.6 GB). The new media are held in memory until the result is written; a streaming version is a larger change than a patch release.
- A text that ends with a placeholder word ("Ich habe das Bild weggelassen" becomes "Ich habe das"): the phrases are from memory and the rule cannot tell them apart without a real sample with the invisible marks.
- A system line with ": " in it gets a phantom sender, and a re-import with another time zone doubles the messages (no warning).
- "Abgelehnter Videoanruf" without a full stop is read as text: unknown whether real exports look like that.

## 1.0.0

The first stable release. The program is the one of 0.13.6; this version changes only how it presents itself.

- The "Experimental" label is gone from the interface (all 11 languages), the README and the landing page (the badge says 1.0 now). A plain note stays in the README: restoring a backup normally replaces the whole Signal state of that device, and Signal's backup format is not officially documented and may change with any update.
- What 1.0 stands for: WhatsApp (iPhone) and Telegram Desktop exports go into a local Signal backup, as a desktop program, a command line tool and a browser version that uploads nothing; text, pictures, videos, voice messages, stickers, calls, polls and contacts; several exports of one chat merge into one without doubles; the two versions of a picture or video that WhatsApp sends in HD are joined; a debug report explains every step in numbers.
- Known limits, unchanged: a WhatsApp text export does not say what a message answered or who reacted to it, so replies and reactions cannot be imported from it; omitted media ("Bild weggelassen") stays a missing file. The joining of two versions of a video (0.13.6) is tested with generated files; if a pair of videos is still doubled, the debug report names the reason.

## 0.13.6

- **Videos that were sent twice are joined now, too.** A real chat showed two videos each twice in Signal: the two versions of one clip were only 8 and 14 percent apart in size (1.2 and 1.3 MB, 1.4 and 1.6 MB), sent 5 and 13 s apart. The search wanted a video to be a fifth bigger, so it never looked at them. Now two videos of one sender that follow each other within a minute count as the two versions when the bigger one is at least 5 percent bigger, the shape fits (aspect ratio within 3 percent, turned clips counted as shown) and the length is within 0.35 s. Further apart than a minute the old rule stays (a fifth bigger), and two files of one size are still two videos. The bigger file is kept at the place of the first message, as for pictures.
- **Debug report: videos that were not joined.** A new line lists the videos of one sender closest in time that stayed two, with the reason, the shapes, the lengths, the sizes and the time between them (numbers only), so a video that is still doubled shows why.
- A test with the numbers of that chat; the old tests (another length, another shape, the same size, a rotation flag) still hold.

## 0.13.5

- **The preview showed 59 messages too many.** The real report of the same chat said 3672 texts in the preview and 3613 in the import. The cause was only in the preview: its stand-in for a picture message had no caption, so the export without media could not match its caption lines ("Bild weggelassen" plus the caption) against the pictures of the other export and counted them as new messages. The import itself was right (it wrote 3613 texts and skipped those captions as already there). The preview now builds the stand-in with the caption, so the numbers it shows are the ones the import writes. A test imports the same two exports in both orders and compares preview and import job by job; it fails without the fix.
- Not changed, and not proven either way: whether pictures or videos still stand twice in Signal. This report shows no HD pair near the thresholds (the 20 same-size pairs are 18 within a second and 2 within two minutes, which is about what different pictures of one album produce by chance), and one file that two messages share.

## 0.13.4

Measured with the real report of the same chat (826 MB ZIP, 1.4 GB result): **0.13.3 took the import from 61.9 s to 44.5 s** (voice messages 28.5 s to 16.1 s with three at a time, 576 times real time instead of 326; the import no longer searches for HD twins again, 3.9 s; the preview's search read 112 MB instead of 661 MB). What is left of the 44.5 s: building and copying the media 19.1 s (43 %), voice messages 16.1 s (36 %), verification 8.5 s (19 %). This version adds the numbers for the next step and one more check for the doubles.

- **Debug report: where a big file's time goes.** The 330 MB video took 10.6 s (31 MB/s, small files go at about 90 MB/s), of which encrypting and writing was only 3.0 s. The line for every big file now also says the time of reading from the ZIP, of the ZIP's own checksum, and of unpacking (for a compressed file).
- **Debug report: reading the chat files.** The preview took 8.6 s but the steps inside it only 5.7 s; a new line says how long reading the chat files of the exports took (it happens before the steps).
- **Debug report: pictures that lie on their side.** The last report counted 255 pairs of pictures with the same shape turned by 90 degrees (a portrait and a landscape picture). If one of them is the HD version of the other with a rotation flag, the export would show it twice in two orientations. For pairs of very different size the thumbnails are now also compared turned by 90 degrees; `turnedTwin` in the list says it is one picture. Only counted, never joined (the debug page only; it costs a little time there).

## 0.13.3

A real report of a 1.4 GB chat (import 62 s, preview 10 s) showed where the time goes: voice messages 46 %, building and copying the media 33 %, the verification 14 %, the search for HD twins 6 % (and 92 % of the preview). This version takes the three things that can be improved without a trade-off.

- **The search for HD twins reads far less of the file** (how much less the next debug report will show; by the sizes involved, several times less). It read the whole of 753 pictures (661 MB in the preview) to find their size, and again to make the thumbnail. In a stored ZIP it now reads the first 48 KB of a picture for its size and, for the thumbnail, only the start of the file, which holds the whole first scan of a progressive JPEG; a cut-off thumbnail is never used (it either matches the full one exactly or the whole file is read as before). A compressed ZIP or a different kind of file is read whole, as before. In the real report the search was 6.6 s of the preview's 7.1 s.
- **The import does not search again.** The preview already joined the HD twins and keeps the result with the export; the import (same "What to import" filter) reuses it and says so in the debug report. In the real report that was 3.9 s of 62 s.
- **Voice messages are converted three at a time** (it was one after the other: 28 s for 103 messages, the codecs idle between them). A message that fails while others run is tried once more alone before it counts as failed, so a browser that cannot do it in parallel ends up as before. The debug report says how many ran at a time and how many were tried again.
- **Debug report:** a new reason `turned` for pairs of pictures that are the same but one lies on its side (counted, not joined), the number of pictures read from the start of the file or whole, and for big files the split of the time into reading and encrypting/writing.

Not changed, on purpose: the verification (14 %) decrypts every new file again and checks its hash; that is the safety net, and shortening it would be a trade-off. The AAC bitrate of voice messages (48 kbit/s makes them about 3 times the size of the WhatsApp originals) is also unchanged.

## 0.13.2

- **The debug report now has the numbers to find what is slow.** A real report of a 1.4 GB chat (61 seconds for the import) showed where the time goes only by reading timestamps. Now the report (debug page only) says it directly:
  - **Time per step**, biggest first, with the share of the total (reading the exports, voice messages, the search for HD twins, building the messages and media, copying, encrypting, the validator, verification).
  - **How much each step read from the chosen file** (the browser counts it): megabytes and number of reads. The old counter ran up to 2.2 times the size of the file; now it shows which step does the reading.
  - **Voice messages:** time in total, mean and slowest message, seconds of audio, speed as a multiple of real time, decoding and encoding time, size before and after.
  - **HD twin search:** how many pictures were opened for their shape, how many thumbnails were made, how many videos were looked into and how (by range or streamed, and how many MB), each with its time. The closest misses of the content check now also say the sizes of both pictures and the time between them.
  - **Big files:** a line with the time and the speed (MB/s) after every file of 16 MB or more.
  - **Verification:** how many new files were decrypted and how many MB.
- **The search for HD twins reads far less of a video.** The two versions of a video are compared by length and shape, which sit in the "moov" box. In a stored (not compressed) ZIP entry that box is now found by reading only the headers of the boxes and jumping over the media data (a few KB instead of the whole video; a real report showed about 600 MB read for the search in the preview). A compressed file is still read from its start, but only up to the moov box.
- **The number of joined HD twins is the same in the preview and in the import.** The import reuses the preview's result, so its search found nothing left to join and the statistics showed no twins. The result is now kept with the export and counted in both.

## 0.13.1

- **Finding the two versions of an HD picture is about 35 times faster.** 0.13.0 decoded both pictures of every pair completely in JavaScript, about 1.2 to 1.6 seconds for one HD photo on a computer and several times that on a phone, so an import with many HD pictures took minutes longer. WhatsApp's HD pictures are progressive JPEGs, and the first scan of such a file holds the average of every 8 x 8 block. The program now reads only those numbers (new file `src/jpegdc.js`, Huffman-coded differences of the luminance) and builds the 24 x 24 thumbnail from them without decoding the picture: 36 to 44 ms for the HD photos of the real export instead of 1.2 to 1.6 s, and both real pairs are decided in 0.1 s. The result matches the decoded picture (mean difference 0.3 to 0.8 on real files, about 1 on the test pictures; the pairs differ by 0.3 and 0.8, other combinations by about 60, the limit is 4). A JPEG that is not progressive, or that cannot be read this way (restart markers, RGB-coded, damaged), is decoded as before, so the result never depends on the file type. In Chromium on the real files one pair now takes about 50 ms instead of 5 to 9 s. The debug report shows how long the search took (`looking for the two versions of HD pictures`).
- **HD versions that arrive late are found too.** A real chat still showed some doubles: in an album the HD versions can be listed 10 to 25 seconds after the normal ones (a big video even later), outside the old 8-second window. Pictures are now compared within 2 minutes, videos within 5 minutes. The content check, not the time, decides, so two different pictures are still two pictures.
- **Turned videos.** A video that carries a rotation flag (width and height swapped in the shown size) is now compared by the size it is shown at, so a video and its HD version are found even if only one of them has the turn baked in.
- **The files are only opened when needed.** Pairs are first judged by kind, size and time (nothing is read); the shape and length of a file, and the thumbnail of a picture, are read only for pairs that pass, once each.
- **Debug report:** the line "looking for the two versions of HD pictures" now also says how many pairs were compared and not joined, and why (same size, shape, length, content, unreadable), plus the closest misses of the content check (numbers only). That shows whether a remaining double was never compared or was judged different.

## 0.13.0

- **WhatsApp pictures and videos sent in HD appear once, not twice.** When a WhatsApp picture or video is sent in HD, the chat export lists two files and two messages: the normal version and, a second or two later, the HD version (in an album the order can be mixed). Signal showed every one of them twice (a real export: 62 KB and 675 KB, then 102 KB and 1.3 MB). The importer now keeps the bigger file, at the place and time of the first message, and does not import the smaller copy. Two attachments of the same sender within 8 seconds are joined only if their content is the same: for pictures a small grey thumbnail has to match (in the real export the mean difference was 0.3 and 0.4 for the pairs and about 60 for other combinations; the limit is 4), the shape must be the same and the size must differ; for videos the length (0.35 s), the shape and a different file size. Two different pictures sent together, and one picture sent twice (same size), stay as they are. The preview and the debug report show how many copies were joined (`hdTwins`). Only WhatsApp exports are checked.
- New dependency: **jpeg-js** (only its decoder; BSD-3-Clause, with a part under Apache-2.0), see `THIRD-PARTY-NOTICES.md`.

## 0.12.1

- **A picture's caption is one message whichever export comes first.** A real debug report showed the same chat built in two orders from the same three exports (a ZIP, and two text exports without media): ZIP first gave 3613 text messages, a text export first gave 3672. In an export without media a picture with a caption is a line "Bild weggelassen" plus the caption, which is imported as plain text. When the ZIP came afterwards, its picture with that caption was added next to the text, so 59 captions stood twice. The picture now takes the place of the caption text (same sender, same caption within 2 seconds, text not claimed by an exact match, not edited in Signal). The order ZIP first was already right. The debug report shows `captionsJoined` in the job statistics.
- The question of the pictures that look doubled in Signal for iPhone is not settled by this: in the written file every picture is stored once (1185 picture messages, 1184 different files, none with several files, none twice in the list).

## 0.12.0

- **Telegram: replies become real Signal replies.** The Telegram export names the message that a reply answers (the link in the reply box; the layout was checked against the Telegram Desktop 7.5.3 source: `In reply to <a href="#go_to_message<id>">this message</a>`, with the file name in front of it when the message is on another page, and plain text for a reply to a message in another chat, which stays a `↩` line). When that message is part of the same import (or already in the chat), the reply is written with a quote, as in Signal itself: sent time and author of the answered message, its text (or its file type and name if it was a photo or file), and the reply's own text without the `↩ ...` line. If the answered message is not there, the line stays as before. Signal's validator accepts the result, and the quote layout follows the one in the Signal for iPhone source. Messages imported with the `↩` line earlier are recognised as the same messages (no duplicates); with "Update already imported chats" on they become real replies.
- **Animations are flagged as GIFs.** A Telegram animation (a GIF stored as a looping video) now gets Signal's GIF flag, so it plays in a loop like Signal's own. Read from the Telegram Desktop 7.5.3 source (supplied by the user): an animation has either a preview link (`animated_wrap`) or, when its preview was not exported, is a plain video titled "Animation"; both are recognised. For WhatsApp the file name `...-GIF-...` is taken as the sign; that wording is a guess, not seen in a real export.
- **Not built, on purpose:** real group events ("X was added") for WhatsApp. They need the Signal account IDs of the members (the format has no field for a name or number), which a WhatsApp export does not have; the group lines are skipped as before, not written as text. Group created / group photo changed alone would duplicate what Signal already shows for an existing group.

## 0.11.9

- **A call that a Focus mode silenced now gets Signal's own state.** The Signal for iPhone source (supplied by the user) has a call state `MISSED_NOTIFICATION_PROFILE` ("missed because of Do Not Disturb"); WhatsApp's "Stummgeschalteter Videoanruf. Fokusstatus" was written as a plain missed call until now. It is used for incoming calls only (for an outgoing call iOS has no such state and treats it as missed anyway). With "Update already imported chats" switched on, calls imported earlier as plain "missed" are corrected and keep their call id.
- Checked against the same source and found to match already (no change needed): the fields of the chat and contact frames we create, the delivery status of outgoing messages, how attachments are restored (one reference per attachment, the media overview lists only these), the order of items within a chat, and the limits for long texts (iOS keeps text beyond 2 KiB and cuts it only far above that).

## 0.11.8

- **Voice messages now also carry their loudness curve.** The source of Signal for iPhone 8.40 (supplied by the user) documents the field: `FilePointer.audioWaveform` (14) is one byte per bar, at most 100 bars, 0 = silence, 255 = loudest; and iOS reads it, together with `audioDurationSeconds` (15), when a backup is restored. It does not work the curve out for an imported file, so the bar stayed flat. The curve is now made while the voice message is converted: in the browser from the audio the browser's own decoder produces, in the desktop/CLI version from a second ffmpeg run. Method as in Signal's app (equal parts, mean of the squared samples, decibels, everything below -60 dB is silence); written independently, no code taken over. A voice message that stays Ogg/Opus (no conversion possible) gets the length but no curve.
- **Browser version: decrypting with CBC checks the whole padding now.** The browser's crypto stand-in looked only at the last padding byte (1 to 16); Node, and so the desktop version, checks that all padding bytes agree. With a wrong key the browser version therefore accepted garbage about 1 time in 16 instead of 1 in 250. Backup files stay protected by their HMAC, so no data was ever read wrongly, but the checks are now the same. This also fixes a test that failed by chance about once in 250 runs (it expected an error that the random garbage sometimes does not cause, also in Node): it now compares the stand-in with Node over 60 wrong keys.
- Confirmed from the same source: the length must be greater than 0 and at most a day, otherwise iOS ignores both fields (ours always is). Not yet seen on a real iPhone: please test with a fresh import.

## 0.11.7

- **Voice messages now carry their length.** Signal showed `0:00` and a flat bar for an imported voice message until it was played, because the file pointer had no length. The length (seconds, from the Ogg/Opus file before the conversion) is now written into the pointer (field 15, a 32-bit float; libsignal's validator takes it as the known field `audio_duration_seconds`). Works in the browser version and in the desktop/CLI version. Not verified in Signal for iOS itself: please test with a fresh import.
- **Not done: the waveform.** The pointer has a field for it (14, bytes), but its exact format is not known and was not guessed; Signal draws it itself when the voice message is first played.

## 0.11.6

- **Debug report: the picture-message structures of our own chat were missing.** A real report (0.11.5) showed only Signal's own messages: ten different labels (one per number of attachments) filled the list before our chat came. Now the labels are by owner, direction, file in backup and one/several attachments, ours come first, and an album is cut after two attachments (`3:...+4`).
- **Debug report: `list of media files`**: the entries of the `files` list against what the messages point to (entries, different ones, files used, used more than once, listed but unused, used but not listed). Numbers only.
- Finding from the real report of 0.11.5: the written file holds every picture once (1185 picture messages, 1184 different files, no message with several files, 39 neighbouring pictures of the same size and none of them the same file), so the pictures that Signal shows twice are not twice in the file.

## 0.11.5

- **Browser version: an old copy of the worker file can no longer run.** A real report from a page labelled 0.11.4 lacked the lines that 0.11.3 and 0.11.4 added to the report of the written file, so the page (`ui.js`) was new while the worker (`worker.js`, the engine) was an older copy. Page and worker are separate files and had no check against each other. Now the worker file is loaded with the version in its address (`worker.js?v=0.11.5`), the worker says its version when it starts, and the page compares it with its own. On a mismatch the page loads the worker again once with a time added to the address (so nothing can come from the browser's memory) and logs it. The report says `Worker (the engine): version …` in its head and `worker: version …` in the log, with `NOT the same as the page!` if they ever differ.

## 0.11.4

- **Debug report: why pictures could show twice in Signal.** Two new lines per chat of the written file, numbers only: `twin media` (pictures in a row of the same sender that look like one picture twice: same pixel size, nearly the same file size, how far apart in time, and whether the file is the same) and `structure of a picture message` (the field numbers of one picture message of ours next to one that Signal wrote itself, by direction and by whether the file is in the backup: lengths and mime types only, no names, no times, no content). The files of a real run show no picture twice, yet Signal shows many twice, so the structure is compared with Signal's own.

## 0.11.3

- **Debug report: checks of the written file against duplicates** (counts only): messages that share sender and sent time, messages with more than one file, media messages against different files, files that several messages point to. They tell a photo that is twice in the file from one that only Signal shows twice. In the last real report (0.11.0) the finished file held 1297 media messages but 1296 different files and only one file used twice, so the doubled photos reported from Signal are not in the file; the cause is not found yet.

## 0.11.2

- **Fix: converted voice messages had no duration and stopped when played.** A real file from an iPhone (Safari) showed it: Safari hands over the AAC settings as a whole `esds` descriptor (39 bytes), Chrome as the two bytes of the AudioSpecificConfig. The program wrapped the Safari form as if it were the two bytes, so no player could read the file ("audio object type 0"). The right two bytes are now taken out of either form. A repaired copy of the real file (same frames, correct settings) decodes in ffmpeg: AAC, 48 kHz, mono, 108 s.

## 0.11.1

- **"Bild weggelassen" at the end of a caption line.** A real report still showed 58 texts that stood next to a picture the other export had, with a different text. A look at real exports with media showed why: there the caption stands *before* the file on the same line ("Caption <Anhang: ...>"), so without media it should be "Caption Bild weggelassen" - one line, not two. The placeholder at the end of a line is now cut off as well, and the caption is not added again when the chat already has the picture with that caption. Still a guess about the wording of an export without media.
- Debug report: per export the number of captions that were cut and of texts that still contain a placeholder word (counts only).
- Confirmed by a real report on an iPhone (Safari): all 103 voice messages were converted to AAC by the browser.

## 0.11.0

- **Voice messages are converted in the browser.** WhatsApp and Telegram voice messages are Ogg/Opus, which Signal on iPhone cannot play. The browser version now reads the Ogg file itself, decodes it with the browser's own Opus decoder, encodes AAC with the browser's AAC encoder and packs the result into an `.m4a`, like the desktop version does with ffmpeg. Nothing is downloaded and no codec is added to the program. Where the browser has no AAC encoder (for example Firefox) the voice messages stay as they were, and the result says how many. Not yet verified with a real phone: the AAC encoder of the browser could not be tested here, only the reading, the packing (checked with ffmpeg) and the flow.
- **"Verpasster Videoanruf. Zum Zurückrufen tippen"** (and "Abgelehnter ...", in English "Missed video call. Tap to call back") is now a missed call, no longer a text from the other person.
- **"Bild weggelassen" is no longer a text.** In an export without media a picture with a caption is the line "Bild weggelassen" plus the caption; only the caption is kept. If the chat already has that picture with the same caption (from the export with media), the caption is not added a second time. More kinds are recognised (Foto, Videonachricht, Sprachnachricht, Kontakt, Standort, Datei, ...). Unverified guess: that this is the shape WhatsApp writes; no real export with a caption was at hand.

## 0.10.1

- **A chat's messages are written in time order.** When a chat is built from two exports (or older messages are added to a chat that has newer ones), the older messages used to sit behind the newer ones in the backup file. A real report showed everything up to December inside the file, yet Signal showed the chat only up to the end of September, which is exactly where the second export's messages, written last, ended. Whether Signal really depends on the order is not confirmed; Signal's own backups list a chat oldest first, so the result now does too. Only chats that were written to are re-ordered; nothing else moves.
- **Debug page:** the report now also reads the finished file back and tells, per chat, how many messages it holds, the first and last day, how often a message is older than the one before it, and the month counts of the file itself (not of the copy held in memory), plus the order before sorting.

## 0.10.0

- **License change: MIT** (Copyright (c) 2026 Dominic M. Müller). Versions up to 0.9.x were published under AGPL-3.0-only and stay under it for those who received them.
- **libsignal is no longer part of the program.** It was the only reason for the AGPL. It stays a development dependency of the automated tests, which still validate every finished backup with it (`test/helpers/libsignal.js`, loaded through `SCI_VALIDATOR` by `test/setup.mjs`).
- The desktop version and the command line no longer run Signal's validator themselves; like the browser version they decrypt every new attachment again and compare it. A validator can still be plugged in with the environment variable `SCI_VALIDATOR`. Without one the result says "not validated" instead of "invalid", and the command line fails only if a validator says no or an attachment does not match.
- New: `THIRD-PARTY-NOTICES.md` (notices of the packages bundled in the browser version); footer of the page names the license and the author in all 11 languages.

## 0.9.4

Two exports of one chat no longer leave the same text twice; the debug page is shorter
- **The same text 1-2 seconds off is the same message.** Two exports of one chat made on different phones can differ by a second or two for some
  messages. A real report: 150 of 2949 texts were written twice (once from each export). Now a text with the same sender and the same wording within 2
  seconds of a message that is already in the chat counts as that message. Each old message is used once, and exact matches come first, so two identical
  texts sent a second apart stay two messages. Only texts are matched this way (not calls, media or other senders).
- **Debug page:** the long list of chats to remove is folded away until you open it (and scrolls inside when open), and there is a *Jump to the debug
  report* link, so you no longer scroll to the bottom.

## 0.9.3

Debug report: why two exports of one chat do not fit together, and where a chat has holes (debug page only)
- For every new message that is written next to old messages of the same chat (the second export of a chat, or Signal's own messages) the report
  counts **how it relates to what is at that time**: the same message written a little differently (invisible characters, punctuation, a caption
  of a media message, the other sender, 1-2 seconds off) or nothing there at all. Counts only, never a text.
- **Stretches of 3+ days without a single message**, for each export and for each written chat at the end. Shows at once whether an export has a
  hole (and whether the other export fills it).

## 0.9.2

Photos and videos could show up twice: every new message now gets its own sent time
- A WhatsApp export knows only whole seconds, and pictures sent together (an album) share one. Signal keeps **one message per sender and sent time**
  in a chat, so two messages with the same sender and time can be mixed up when the backup is restored (a photo then appears twice, once as a
  picture and once as a grey card). A report of a real chat showed 135 such groups of media. Now the first message of a second keeps the time, the
  next ones of the same sender get +1 ms, +2 ms … (in the order of the export) and times that the chat already uses are skipped. The shown time stays the
  same to the second, and importing the same export again still finds every message (matching is by sender and second).
- Extra cards of a shared contact file use the same rule.
- The debug report no longer says "most likely ended for lack of memory" about an earlier page whose run was logged to its end (import and save); it
  says that the page was put away later.

## 0.9.1

Debug report: **month by month** what became of each export, and a check for pictures that are in a chat twice (debug page only)
- Per export and per month: how many messages were added, were already in the chat, were skipped (system lines, media the export left out) or
  updated. Shows at once whether a stretch of time (say two months) came in, was taken for "already there", or was skipped.
- At the end of the run, per written chat: messages and media **per month**, and *media checks*: media messages, attachments without a file in the
  backup (Signal shows those as a grey card), **files that are in the chat twice** (same content) and media messages of the same sender in the same second.
- Only counts and months: never a name, number or text. A test checks this.

## 0.9.0

More detail in the debug report - on the debug page only (`/importer/debug/`); the normal page does not ask for it
- Per export: the messages by kind as the source read them, how many matched an old message exactly, how many were paired by the second, how
  many are new or replaced, and what the chat held **before and after** (counts by kind), plus the state of every written chat at the end of the run.
- The **time of each step** (reading the backup, building, copying media, encrypting, validating, verifying).
- The **shape of lines that do not become a message** (system lines, left-out media, calls with a status text): known WhatsApp words stay, other words
  become `a`, digits `9`, names/numbers/links are masked. Optional (off by default): a few sample lines with the names replaced.
- *Save as file* next to *Copy report*.
- Tests check that this detail contains no name, number, link or message text, and that it is absent without the debug option.

## 0.8.4

- **Fix:** a call with a duration in hours ("1 Std.", "2 Std.") was reported as "Unknown call status" and imported as a **missed** call. It is a connected
  call now, like "5 Min." and "30 Sek." (English: "hr", "hour"). Found in the warnings of a real import.
- The saved ZIP is named with the **time** too (`SignalBackups-2026-12-17-0902.zip`): two saves on one day got the same name, and the debug report
  of a real run showed that two different results (a text-only one and the combined one) were easy to mix up.

## 0.8.3

Finding out why only one of two chosen files arrives (reported on iPhone Safari; in Chromium both arrive and the tests pass)
- After choosing files the page now says **how many files the browser handed over** ("Files chosen: 2. Reading…").
- The debug report logs the pick (number, type and size of each file, no names) and how many exports were added or failed (with the error codes).
- Cause not found yet; **hypothesis, unverified**: Safari on iOS returns only one file for some selections. Files can be added one after the other: every
  addition joins the list, and exports of the same chat share one target.

## 0.8.2

Two exports of one person (for example a ZIP and a .txt that only partly overlap), also when the person is not in Signal yet
- Tested now (both orders, ZIP first and .txt first): one new chat, every message once, a photo only once, the preview says the same as the result.
- Fix: exports of the same chat now **share one target**. Typing the number (or the name, or choosing an existing chat) on one card fills it in on the
  other cards at once; before, the second card stayed empty and blocked the import until the number was typed a second time.
- New button **"Not the same chat"** on such a card, if two exports only have the same name.

## 0.8.1

Choosing files
- **Several files at once** can be chosen (browser: "Add ZIP or text files…"; desktop: the same dialog with multiple selection).
- A **chat text file on its own** (for example "WhatsApp Chat with X.txt", an export without media) is an export now; the file name does not matter,
  the chat partner's name still comes from it. No ZIP is needed.
- A chat text file chosen **together with its photos and videos** (browser) is one export with those files as its media, like a folder.
  Several text files chosen together become one chat each; other loose files that belong to no text file are listed as not used.
- A file is taken for a ZIP if it starts with "PK", otherwise for a chat text; a text that is no chat is refused with an error.
- Not tested on a real phone: the file chooser of iOS Safari (it ran in Chromium).

## 0.8.0

Updating chats that are already in the backup
- New box per chat: **Update messages already in this chat** (on by default; `--update` on the command line). An already imported message
  is now rebuilt from the export and **replaced** if it comes out differently (a call that was read as a text line, a changed call outcome, text
  styles, another file) - before, it was only skipped and stayed wrong forever. The preview counts the updated messages.
- Which message is which: **sender and second**. Different senders in the same second are never paired, except a call (it may be an old text
  line of the other side). A call keeps its call id.
- What stays: the delivery/read state of the old message, its exact time (same second), timers, and the extra parts of a text message (quote,
  link preview, reactions). A message with an edit history in Signal is left alone and counted.
- Files already in the backup are reused without reading or encrypting them again (same name, and the same size when the name is unchanged).
  The old file of a replaced attachment stays in the files folder.
- Not verified: how the real Signal app shows a replaced message (the result passes libsignal's validator and is read back by the tests).
  Which Signal field holds the edit history is from memory of the format and unverified; any message with that field is left alone.
- Without the box (or without `--update`) nothing changes: duplicates are skipped as before.

## 0.7.3

- **One ZIP, always.** The result is saved as a single ZIP by default on every device (0.7.1 offered 500 MB parts on iPhones). Splitting into
  parts is still possible, but only behind the folded line "Download as" and never by default. The ZIP is also shown as a link: the
  download starts by itself, but a phone may refuse a download that does not start from a tap, so the link is there to tap.
- Not verified: how Safari on an iPhone copes with saving one very large ZIP (over 1 GB). It was not tested; the stages of saving are in the debug report.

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
