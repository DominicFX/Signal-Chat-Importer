# Report a problem or an export that is not supported

Which samples and tests are needed most is listed in [HELP-WANTED.md](HELP-WANTED.md).

No programming needed:

1. Open the importer and, at the bottom, **"Export not recognized, or something not working?"**.
2. Choose the file that fails (ZIP, TXT, HTML, JSON ...), say in one or two sentences what you expected, and press **Create report**.
3. Open a GitHub issue with the button below the report, or save it as a file and send it to the maintainer.

The report describes how the files are built, not what they say: file types and sizes, the shape of file names and lines (unknown words
become `a`, digits `9`, senders are not written), tag and class names of HTML, key names of JSON, repeated system markers such as
"<Media omitted>", warnings, and the program's log. Read it before you post it - GitHub issues are public. Never attach a chat export.

**For maintainers:** the report is one text file made to be handed to a developer or a coding assistant as it is. The format of a new
export is under "Exports"; `src/report.js` says what each part is.

# Adding a chat source

By contributing you agree that your contribution is licensed under the MIT license of this project (see `LICENSE`).

A source turns an export of another messenger into a list of normalized messages. The rest of Signal Chat Importer
(Signal backup handling, attachments, UI, CLI) does not care where the messages came from.

1. Create `src/sources/<name>.js` exporting an object:

   ```js
   export const mysource = {
     id: 'mysource',                 // used for --source=
     label: 'My messenger (JSON export)',
     marker: 'result.json',          // file that identifies the export
     load(dir, { timeZone, me }) {   // dir = the export (ZIP or folder): dir.readText(name), dir.read(name), dir.has(name)
       return { messages, senders, me, warnings };
     },
   };
   ```

2. Register it in `src/sources/index.js` (`SOURCES`).
3. Every message must look like this (details in `src/sources/index.js`):

   ```js
   { ts, sender, outgoing, kind: 'text' | 'attachment' | 'call' | 'deleted' | 'empty' | 'system',
     text, file, video, callState, selfDeleted }
   ```

   `ts` must be unique and ascending (Signal identifies messages by author + time); `file` is relative to `dir`.
4. Add tests with **synthetic** data - never commit real chats. Run `npm test`.

Samples of real exports (anonymized!) for formats that are not verified yet are very welcome.

## Translations

The interface texts live in `ui/i18n.js` (one block per language, English is the reference) and the flags in `ui/flags.js`.
To fix or add a language, copy the English block, translate the values and keep the `{placeholders}` and `<b>` tags exactly
as they are - `npm test` checks that every language has all keys with the same placeholders. Texts avoid plural forms
on purpose ("Messages: 3"), so they work in every language. The current translations were written by an AI model and are
not reviewed by native speakers, so corrections are very welcome.
