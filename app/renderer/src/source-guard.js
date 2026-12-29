// A line such as `> [!note]Milk` or `> [!note]: x` starts like a callout and is none: the header needs a space after it. The
// Paper editor's Markdown reader then takes nothing of the line and starts on it again, for ever, until the memory is full. That
// is so in every editor from before Barkpark's own fix (782b005a80 on its main, `scanBlockquote`), and the editor comes from the connected
// Barkpark first, so it is not enough to mend the copy that ships here (renderer/vendor). With the bracket escaped, the line
// reads as the fixed editor reads it: a quote with the words as they stand.
// The same happens to a quote with another line end in it (a carriage return, as in text pasted from Windows, or U+2028 and
// U+2029), and there Barkpark has no fix yet. Those are ends of lines: each part becomes a line of the quote.
const HEADER = /^>\s*\[!(\w+)\]([+-]?)(?:\s+(.*))?$/, LOOKS = /^>\s*\[!\w+\]/, ENDS = /[\r\u2028\u2029]/;
export function readable(markdown) {
  if (typeof markdown !== 'string' || !markdown.includes('>') || !(markdown.includes('[!') || ENDS.test(markdown))) return markdown;
  let fence = 0; // in a code block, which takes every line as it is
  const escaped = line => (LOOKS.test(line) && !HEADER.test(line) ? line.replace('[!', '\\[!') : line);
  return markdown.split('\n').map(line => {
    const ticks = /^(`{3,})(.*)$/.exec(line);
    if (fence) { if (ticks && ticks[1].length >= fence && !ticks[2].trim()) fence = 0; return line; }
    if (ticks) { fence = ticks[1].length; return line; }
    return line.startsWith('>') ? line.split(ENDS).map((part, i) => escaped(i ? '> ' + part : part)).join('\n') : line;
  }).join('\n');
}

// A field gives every line end back as one, so a note that holds a carriage return stood there as changed as soon as its source
// was opened, and leaving it saved words nobody had written. What the field shows is what a change is measured from.
function shown(editor) {
  const area = editor._sourceEl;
  if (editor._mode !== 'source' || !area || area.value === editor._sourceOriginalMd) return;
  area.value = readable(editor._sourceOriginalMd); area.setSelectionRange?.(0, 0);
  editor._sourceOriginalMd = area.value;
}

// Every way Markdown gets into the reader: the source is left, a copy of it is asked for, and Markdown is pasted.
export function guardSource(Canvas) {
  const editor = Canvas?.prototype;
  if (!editor || Object.hasOwn(editor, 'bdSourceGuard')) return;
  Object.defineProperty(editor, 'bdSourceGuard', { value: true });
  const wrap = (name, make) => { const real = editor[name]; if (typeof real === 'function') editor[name] = make(real); };
  wrap('_enterSourceMode', real => function (...args) { const answer = real.apply(this, args); shown(this); return answer; });
  wrap('_exitSourceMode', real => function (...args) {
    const area = this._mode === 'source' ? this._sourceEl : null;
    // Source nobody has written in is not read at all, and is left as it is.
    if (area && area.value !== this._sourceOriginalMd && readable(area.value) !== area.value) area.value = readable(area.value);
    return real.apply(this, args);
  });
  wrap('recoverySnapshot', real => function (...args) {
    const area = this._mode === 'source' ? this._sourceEl : null, written = area?.value, safe = readable(written);
    if (safe === written) return real.apply(this, args);
    // The editor reads `value`: what stands in the field, and where the caret is, does not change.
    Object.defineProperty(area, 'value', { configurable: true, get: () => safe });
    try { const snapshot = real.apply(this, args); return snapshot && 'raw_source' in snapshot ? { ...snapshot, raw_source: written } : snapshot; }
    finally { delete area.value; }
  });
  wrap('_pasteMarkdown', real => function (view, event, ...rest) {
    const data = event?.clipboardData, text = data?.getData('text/plain'), safe = readable(text?.replace(/\r\n?/g, '\n'));
    if (!text || safe === text) return real.call(this, view, event, ...rest);
    return real.call(this, view, { clipboardData: { getData: type => (type === 'text/plain' ? safe : data.getData(type)) }, preventDefault: () => event.preventDefault() }, ...rest);
  });
}
