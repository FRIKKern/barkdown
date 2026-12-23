// What an assistant last read of each document in this run: its revision, the server's proof of what it saw, and the
// blocks as they were numbered then. An edit names a block by the number in that reading (agent-edits.js finds the block
// again by its ID), so an earlier edit that added or removed blocks cannot turn number 3 into another paragraph.
function createReadings() {
  const readings = new Map(), none = Object.freeze({ baseRev: undefined, view: undefined, seen: undefined, cut: undefined });
  return {
    of: id => readings.get(id) ?? none,
    // `cut`: the assistant was given only the first part of a long note, so it may not rewrite the whole of it.
    read: (id, doc, cut = false) => { readings.set(id, { baseRev: doc.rev, view: doc.view, seen: doc.blocks || undefined, cut }); },
    // A new note: the assistant knows its words, not its numbers.
    created: (id, doc) => { readings.set(id, { baseRev: doc.rev, view: doc.view, seen: undefined, cut: false }); },
    // The numbers stay those of the last reading. A block the assistant itself rewrote must be read again.
    saved(id, edit) {
      const { seen: read, cut } = readings.get(id) ?? none, seen = read?.map(block => edit.rewrote && block?.id === edit.rewrote ? null : block);
      readings.set(id, { baseRev: edit.afterRev, view: edit.view, seen, cut });
    },
  };
}
module.exports = { createReadings };
