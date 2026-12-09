// The "redaction" field a record carries when it pins the bytes of an evidence file in which a user folder, name or
// email was replaced or covered. The field is an array of the fixed sentences for the kinds of file the object pins,
// in REDACTION_ORDER, each at most once. It sits on the record's top-level object, or on each item of a top-level
// array that pins such a file.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REDACTION_FIELD = 'redaction';
export const REDACTION_NOTE = Object.freeze({
  file: 'Redacted copy: a user folder, name or email is replaced by <user>, <name> or <email> in text, or covered by a box in a picture; nothing else changed.',
  video: 'Redacted copy: a user folder, name or email is covered by a box; re-encoded losslessly (VP9), so every pixel outside the boxes is unchanged.',
});
export const REDACTION_ORDER = Object.freeze(['file', 'video']);
export const noteKind = file => (/\.(webm|mp4|mov|mkv)$/i.test(file) ? 'video' : 'file');
export const redactionValue = kinds => REDACTION_ORDER.filter(k => kinds.has(k)).map(k => REDACTION_NOTE[k]);

// Match the whole account component, including spaces and non-ASCII bytes. Windows separators
// can be mixed, and a backslash can be literal or JSON-escaped.
const USER_FOLDER = /([A-Za-z]:[\\/]+Users[\\/]+|(?<![A-Za-z0-9_.-])\/(?:Users|home)[\\/]+)(<user>|(?:[^\\/"'<>:|\x00-\x1f]|'(?=[^\s\\/"'<>:|])|\\")+)(?=[\\/"'<>:|\x00-\x1f]|$)/gi;
export const userFolders = text => text.matchAll(USER_FOLDER);

export function redactUserFolders(text, keep = name => name === '<user>') {
  let replaced = 0;
  const value = text.replace(USER_FOLDER, (folder, root, name) => {
    if (keep(name)) return folder;
    replaced++;
    return root + '<user>';
  });
  return { value, replaced };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(JSON.stringify({ field: REDACTION_FIELD, note: REDACTION_NOTE, order: REDACTION_ORDER }));
}
