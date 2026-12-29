// Errors that are shown to the user. Each has a stable `code` and parameters, so the UI can show it in the
// chosen language; `message` is the English text used by the command line and as a fallback.
const TEXT = {
  removeChatMissing: () => 'A chat that should be removed is not in the backup.',
  removeTargetUsed: () => 'A chat that should be removed is also the target of an import.',
  keyInvalid: () => 'The recovery key is invalid (expected 64 characters).',
  keyWrong: () => 'HMAC check failed - wrong key or damaged file.',
  needBackupAndKey: () => 'Please choose the Signal backup and enter the recovery key.',
  noBackupFound: () => 'No Signal backup found there (looking for a folder that contains "main" and "metadata").',
  openBackupFirst: () => 'Please open the Signal backup first.',
  needOutputFolder: () => 'Please choose an output folder.',
  outFolderInsideBackup: () => 'The output folder must not be the Signal backup folder, nor lie inside it or around it - choose a different folder.',
  pathNotAbsolute: () => 'Please give the full path, starting with / or ~ (a relative path would depend on where the program was started).',
  pickerUnavailable: () => 'The file picker is only available in the desktop app - paste the path instead.',
  notFound: ({ path }) => `Not found: ${path}`,
  exportRemoved: () => 'An export was removed - please reload the list.',
  exportNotFound: () => 'Export not found.',
  groupNotFound: () => 'Export or Signal group not found.',
  noExportFound: ({ markers }) => `No supported chat export found (looked for: ${markers}).`,
  noMessages: () => 'No messages recognized - this does not look like a supported chat export (WhatsApp iPhone: lines like "[16.12.26, 14:39:17] Name: text"; Threema on iPhone: messages.txt; Telegram: the exported chat page).',
  exportPassword: () => 'This export is password protected - enter the password of the export (the one chosen or shown when it was created).',
  exportPasswordWrong: () => 'Wrong password for this export.',
  exportDamaged: ({ detail }) => `This export is damaged or incomplete${detail ? ` (${detail})` : ''}. Export it again (a Telegram export needs its "data" folder next to the export file).`,
  threemaAndroid: () => 'This looks like a Threema export from Android, which cannot be read yet (the iPhone export can).',
  noMe: () => 'Could not tell which sender is "me" - please choose it.',
  newGroup: () => 'A new Signal group cannot be created from a backup file - choose an existing Signal group.',
  chatMissing: () => 'The selected Signal chat does not exist in this backup.',
  groupForOneToOne: () => 'This is a group chat in Signal - a one-to-one export cannot be added to it.',
  oneToOneForGroup: () => 'A group export can only be added to a Signal group chat.',
  numberExists: ({ digits, name }) => `A chat with +${digits} already exists (${name}) - choose "Add to existing chat".`,
  mergeChatMissing: () => 'One of the chats to merge does not exist in this backup (any more).',
  mergeSame: () => 'A chat cannot be merged with itself.',
  mergeNeedContacts: () => 'Only chats with one person can be merged (not groups or Note to Self).',
  chooseMember: ({ sender }) => `Choose which member of the Signal group "${sender}" is.`,
  noMembers: () => 'This Signal group has no members that are contacts in the backup.',
  needPhone: () => 'A new chat needs a phone number in international format, e.g. +49 170 1234567.',
  needName: () => 'A new chat needs a name.',
  needScratchFolder: () => 'Please choose a folder for the encrypted temporary files.',
  voiceToolNone: () => 'There is no add-on for this system.',
  voiceToolDownload: () => 'The add-on could not be downloaded. Check the internet connection and try again.',
  voiceToolChecksum: () => 'The downloaded file is not the expected one. It was not installed.',
  voiceToolBroken: () => 'The add-on was installed but does not start on this computer.',
  uploadTooLarge: () => 'This file is too large to be handled through the browser - use the desktop app or the command line.',
  badTimeZone: ({ zone }) => `Unknown time zone "${zone}" - use a name like Europe/Berlin or America/New_York.`,
};

export const ERROR_CODES = Object.keys(TEXT);

export class UserError extends Error {
  constructor(code, params = {}) {
    super(TEXT[code]?.(params) ?? code);
    this.name = 'UserError';
    this.code = code;
    this.params = params;
  }
}

/** Throws a UserError if `zone` is not a valid IANA time zone. */
export function checkTimeZone(zone) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); } catch { throw new UserError('badTimeZone', { zone }); }
  return zone;
}
