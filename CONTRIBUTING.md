# Adding a chat source

A source turns an export of another messenger into a list of normalized messages. The rest of Signal Chat Importer
(Signal backup handling, attachments, UI, CLI) does not care where the messages came from.

1. Create `src/sources/<name>.js` exporting an object:

   ```js
   export const mysource = {
     id: 'mysource',                 // used for --source=
     label: 'My messenger (JSON export)',
     marker: 'result.json',          // file that identifies an extracted export folder
     load(dir, { timeZone, me }) {   // dir = extracted export folder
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
