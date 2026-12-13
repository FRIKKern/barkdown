// The visible word while a profile switch holds the window. From just before `profiles.select` until the reload,
// the workspace (Settings' switch, profile-switch.js) or the whole app root (the assistant's switch, control.js) is
// inert, so nothing typed there can be lost to the other profile. Inert alone shows nothing: clicks and keys simply
// do nothing. This line says why, on top of the workspace, for as long as the hold lasts.
//
// It is one element in <body>, outside #app, so the inert app root never hides it from screen readers; z-index 70
// keeps it under Settings' backdrop (80), so while the sheet is open its own status line is what the person sees.
// It never takes focus and never moves it.
//
// One message per state: a voiced hold is a polite live region, so it speaks each text once. A hold that starts
// while Settings is open stays quiet (the sheet's status line already says the same) until voice() is called when
// the sheet closes mid-switch. A live region inserted with its text already in it is often not read, so the first
// text after a region turns live is written one task later; a hold that ended meanwhile writes nothing.
//
// Newest hold only: a second hold takes over the same element; an older hold's say() or end() then does nothing,
// so a late answer from an earlier switch cannot overwrite or remove a newer one's line.
const CLASS = 'bw-switch-hold';
const newest = new WeakMap(); // document → the hold that owns its line

export function showSwitchHold(doc, text, { voiced = true } = {}) {
  if (!doc?.body) return { say() {}, voice() {}, end() {} };
  let node = doc.querySelector(`.${CLASS}`);
  if (!node) {
    node = doc.createElement('div');
    node.className = CLASS;
    node.append(doc.createElement('p'));
    doc.body.append(node);
  }
  const line = node.firstElementChild;
  const hold = { ended: false };
  newest.set(doc, hold);
  let said = text, live = false, pending = null;
  const mine = () => !hold.ended && newest.get(doc) === hold && node.isConnected;
  const write = () => { pending = null; if (mine()) line.textContent = said; };
  const speak = () => {
    live = true;
    node.setAttribute('role', 'status');
    line.textContent = '';
    clearTimeout(pending);
    pending = setTimeout(write, 0);
  };
  if (voiced) speak();
  else { node.removeAttribute('role'); clearTimeout(pending); pending = null; line.textContent = said; }

  return {
    // A newer text for the same hold. While the first voiced write is still pending, that write carries it.
    say(next) {
      if (!mine()) return;
      said = next;
      if (!pending) line.textContent = said;
    },
    // The sheet that said it has closed: from now on this line speaks, once per text.
    voice() { if (mine() && !live) speak(); },
    end() {
      if (hold.ended) return;
      hold.ended = true;
      clearTimeout(pending); pending = null;
      if (newest.get(doc) === hold) { newest.delete(doc); node.remove(); }
    },
  };
}

// The texts, in one place so both switches say the same thing.
export const holdText = {
  opening: name => `Opening “${name}”… This window is paused and reloads when it is ready.`,
  checking: name => `Checking whether “${name}” opened… This window stays paused until Barkdown knows.`,
  reloading: name => `“${name}” is open. Reloading…`,
};
