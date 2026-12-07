// The "redaction" field a record carries when it pins the bytes of an evidence file in which a user folder, name or
// email was replaced or covered. The field is an array of the fixed sentences for the kinds of file the object pins,
// in REDACTION_ORDER, each at most once. It sits on the record's top-level object, or on each item of a top-level
// array that pins such a file.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REDACTION_FIELD = 'redaction';
export const REDACTION_NOTE = {
  file: 'Redacted copy: a user folder, name or email is replaced by <user>, <name> or <email> in text, or covered by a box in a picture; nothing else changed.',
  video: 'Redacted copy: a user folder, name or email is covered by a box; re-encoded losslessly (VP9), so every pixel outside the boxes is unchanged.',
};
export const REDACTION_ORDER = ['file', 'video'];
export const noteKind = file => (/\.(webm|mp4|mov|mkv)$/i.test(file) ? 'video' : 'file');
export const redactionValue = kinds => REDACTION_ORDER.filter(k => kinds.has(k)).map(k => REDACTION_NOTE[k]);

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(JSON.stringify({ field: REDACTION_FIELD, note: REDACTION_NOTE, order: REDACTION_ORDER }));
}
