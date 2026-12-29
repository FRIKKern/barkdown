// What an assistant last read of each document in this run: its revision, the server's proof of what it saw, and the
// blocks as they were numbered then. An edit names a block by the number in that reading (agent-edits.js finds the block
// again by its ID), so an earlier edit that added or removed blocks cannot turn number 3 into another paragraph.
function createReadings() {
  const readings = new Map(), none = Object.freeze({ baseRev: undefined, view: undefined, seen: undefined, cut: undefined, met: undefined });
  return {
    of: id => readings.get(id) ?? none,
    // `cut`: a long note was given only in part, and this is the first block that was not shown whole.
    // `met`: every block read in this run, so a link taken out of one block can be put into another later.
    read: (id, doc, cut) => { readings.set(id, { baseRev: doc.rev, view: doc.view, seen: doc.blocks || undefined, cut, met: [...(readings.get(id)?.met || []), ...(doc.blocks || [])] }); },
    // A new note: the assistant knows its words, not its numbers.
    created: (id, doc) => { readings.set(id, { baseRev: doc.rev, view: doc.view, seen: undefined, cut: undefined, met: doc.blocks || undefined }); },
    // The numbers stay those of the last reading. A block the assistant itself rewrote must be read again.
    saved(id, edit) {
      const { seen: read, cut, met } = readings.get(id) ?? none, seen = read?.map(block => edit.rewrote && block?.id === edit.rewrote ? null : block);
      readings.set(id, { baseRev: edit.afterRev, view: edit.view, seen, cut, met });
    },
  };
}
// The first block of a note whose end lies past `limit` in the text an assistant was given, or undefined when all of it fits.
// The text ends with the note's Markdown, or holds its blocks as JSON, where a block ends before the next one's ID.
function firstCut(text, limit, doc) {
  if (text.length <= limit) return undefined;
  const { blocksToMarkdown } = require('../shared/portabledoc');
  const blocks = doc.blocks || [], markdown = doc.markdown && text.endsWith(doc.markdown);
  let end = markdown ? text.length - doc.markdown.length : 0;
  for (const [i, block] of blocks.entries()) {
    if (markdown) { const written = blocksToMarkdown([block]); if (written) end += written.length + 2; if (end - 2 > limit) return i; continue; }
    const next = blocks[i + 1]?.id, at = next ? text.indexOf('"id": ' + JSON.stringify(next), end) : -1;
    if (at < 0 || at > limit) return i;
    end = at;
  }
  return blocks.length;
}
module.exports = { createReadings, firstCut };
