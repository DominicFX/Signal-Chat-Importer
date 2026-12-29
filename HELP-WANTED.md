# Help wanted

Signal Chat Importer reads chat exports of **WhatsApp** (iPhone), **Telegram** (Desktop, HTML) and, new in 1.4.0,
**Threema** (iPhone). This page shows where help from users is needed.

**You do not have to program.** A sample of an export format, or a short "works / does not work" report, already helps.

## Before you send anything

- **Never upload real chats, backups or your Signal recovery key.** GitHub issues are public.
- Use a **test chat** with invented content, or use **"Export not recognized, or something not working?"** at the bottom of
  the importer. Its report describes how the files are built, not what they say. Read it before you post it.
- Do not use tools that break a service's terms of use (for example tools that need your Discord user token).
- See [CONTRIBUTING.md](CONTRIBUTING.md) for how to report a format or add a source.

## Messengers

As of 29 December 2026. 🟢 in the app · 🟡 data download from the provider · 🟠 third-party tools only · ⚪ not verified.
Columns are not guarantees: apps change, so a report that something differs is welcome.

| Messenger | Android · iPhone · Desktop | In this importer | What would help |
|---|---|---|---|
| WhatsApp | 🟢 🟢 🟢 (desktop: without media) | iPhone, German (English untested) | Android exports; iPhone exports in other languages |
| Telegram | ⚪ ⚪ 🟢 (phones: no export found) | Desktop HTML, German | JSON exports; other languages; photos, videos, replies |
| Threema | 🟢 🟢 ⚪ | iPhone, German (one small sample) | Android exports; iPhone exports with other people, replies, calls |
| Instagram | 🟡 🟡 🟡 | – | Structure of the message download (JSON) |
| Facebook Messenger | 🟡 🟡 ⚪ | – | The normal download and the separate one for end-to-end encrypted chats |
| LINE | 🟢 🟢 🟢 | – | Text export samples |
| KakaoTalk | 🟢 🟢 🟢 | – | Text export samples |
| iMessage | – · 🟠 🟠 | – | Testers with a Mac (`chat.db`) or an iPhone backup |
| SMS / Google Messages | 🟠 · – · – | – | XML samples from SMS backup apps |
| Element (Matrix) | ⚪ ⚪ 🟢 | – | Do the phone apps export? Desktop export samples |
| Viber | ⚪ ⚪ ⚪ | – | Is "Email message history" still there, and what does it send? |

**Not planned for now:** WeChat (no official chat export), TikTok, Snapchat and X (data download only, partly incomplete),
Discord (the download holds only your own messages), QQ and Zalo (no chat export found).

## Testing the importer

| What | Why |
|---|---|
| Browser version in Safari on the Mac, Firefox, Android browsers, and browsers on Windows and macOS | not tested yet |
| The downloadable apps for Windows and macOS | not yet used by a person |
| Restoring the result on Signal for Android | not tried yet |
| Voice messages converted in the browser, played in Signal on a real phone | please report |
| Very large backups and exports on a phone | memory limits are unknown |
| Folder picker in Chrome and Edge | not tested with the real dialog |
| Merged duplicate chats and updated messages, after restoring in Signal | not verified in the app |
| Translations of the interface | written by an AI model, not reviewed by native speakers |

## Sources

- [WhatsApp: how to export your chat history](https://faq.whatsapp.com/en/android/23756533)
- [Threema: chat export](https://threema.com/en/faq/chatexport)
- [LINE: backing up chats as text files](https://help.line.me/line/smartphone/sp?contentId=20007388)
- [Element: exporting messages](https://ems-docs.element.io/books/element-support/page/exporting-messages)
- [Discord: data package](https://support.discord.com/hc/en-us/articles/360004957991)
