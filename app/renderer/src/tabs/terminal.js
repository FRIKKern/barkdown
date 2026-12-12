// Terminal work tab (C090): a real terminal — a pty in the chat's working folder behind a full emulator
// (xterm.js) — plus a live mirror of every command the assistant
// runs in this chat. The mirror is a strip of its own under the terminal: the shell's screen belongs to the
// shell (on Windows ConPTY overwrote lines written into it; on any platform they would scribble over vim). Keystrokes go to the pty as they are typed; the shell echoes, draws and resizes.
// The ownership contract is unchanged: one shell per tab, a journal, a verified stop, refusals in words.
import { el, esc, iconHtml, basename } from '../ui.js';
import { state } from '../state.js';
import { createTerminal } from '../terminal-engine.js';
import { errorCode, errorText } from '../../../shared/error-code.js';

const api = window.barkdown;
const DIM = '\x1b[2m', WARN = '\x1b[33m', ERR = '\x1b[31m', RESET = '\x1b[0m';

export function mountTerminal(tab, host, ctx) {
  const pane = el(`<div class="bw-pane bw-terminal" role="region"><div class="bw-path" id="path"></div><p class="bw-term-status" id="status" role="status" aria-live="polite" aria-atomic="true"></p><div class="bw-term-search" id="search" hidden><input id="search-q" aria-label="Find in terminal" placeholder="Find"><button type="button" id="search-prev" title="Previous (Shift+Enter)" aria-label="Previous match">${iconHtml('arrow-left', 12)}</button><button type="button" id="search-next" title="Next (Enter)" aria-label="Next match">${iconHtml('arrow-right', 12)}</button><button type="button" id="search-close" title="Close (Escape)" aria-label="Close find">${iconHtml('x', 12)}</button></div><div class="bw-term-host" id="term"><div class="bw-term-surface" id="surface"></div></div><div class="bw-term-mirror" id="mirror" hidden><div class="bw-term-mirror-head"><span class="bw-muted">Assistant ran</span><span class="bw-muted" id="mirror-count"></span><div class="bw-spacer"></div><button type="button" class="bw-icon-button" id="mirror-toggle" title="Collapse" aria-expanded="true">${iconHtml('chevron-down', 12)}</button><button type="button" class="bw-icon-button" id="mirror-clear" title="Clear the assistant's commands">${iconHtml('x', 12)}</button></div><div class="bw-term-mirror-body" id="mirror-body" tabindex="0" role="log" aria-label="Commands the assistant ran in this chat"></div></div></div>`);
  host.appendChild(pane);
  const q = s => pane.querySelector(s);
  let session = null, destroyed = false, starting = null, uncertain = false, startFailed = false, observer = null, checked = false;
  // ctx.engine lets a test hand in a fake terminal; otherwise xterm.js loads.
  const ready = ctx.engine ? Promise.resolve(ctx.engine()) : createTerminal();
  let term = null, fit = null, search = null, themeOf = null;
  // The platform decides the copy and paste keys; a test may hand in both the platform and a clipboard.
  const platform = ctx.platform || (/mac/i.test(navigator.platform || '') ? 'darwin' : /win/i.test(navigator.platform || '') ? 'win32' : 'linux');
  const clipboard = ctx.clipboard || navigator.clipboard;
  const say = (text, color = DIM) => { if (!destroyed) term?.write(`${color}${text}${RESET}\r\n`); };
  // Its name, for the pane and the emulator's input: a screen reader says which shell and folder it is in.
  const nameOf = () => { const root = session?.cwd || ctx.folder(), where = root ? basename(root) : 'the home folder'; return session && !uncertain ? `${session.shell} terminal in ${where}` : !checked ? `Terminal in ${where}` : uncertain ? `Terminal in ${where}, ${startFailed ? 'shell did not start, ' : ''}shutdown unverified` : `Terminal in ${where}, no shell running`; };
  const rename = name => { pane.setAttribute('aria-label', name); term?.textarea?.setAttribute('aria-label', name); };
  rename(nameOf());
  // A short spoken line (copied, could not copy). A new node each time, so the same words twice are said twice.
  const announce = text => { if (destroyed) return; const line = document.createElement('span'); line.textContent = text; q('#status').replaceChildren(line); };
  // Focus that has to wait for the shell is a promise to the person who asked for it. It lapses when they press a
  // key or the pointer anywhere outside the terminal surface before it comes due, and on a closed or hidden tab.
  // say, announce and renderPath check `destroyed` themselves; destroy() drops the claim, so a closed tab never focuses.
  let claim = null;
  function askFocus() {
    claim?.drop();
    const mine = { lapsed: false };
    const lapse = event => { if (!q('#term').contains(event.target)) mine.lapsed = true; };
    document.addEventListener('keydown', lapse, true); document.addEventListener('pointerdown', lapse, true);
    mine.drop = () => { document.removeEventListener('keydown', lapse, true); document.removeEventListener('pointerdown', lapse, true); if (claim === mine) claim = null; };
    return (claim = mine);
  }
  function takeFocus() {
    const mine = claim; if (!mine) return;
    mine.drop();
    if (mine.lapsed || pane.hidden) return;
    term?.focus();
  }
  // Copy: once per selection (a drag changes it many times), spoken only when the clipboard took it, and only the
  // newest copy speaks: an older one that settles late does not overwrite it.
  const copyDelay = ctx.copyDelay ?? 200;
  let copies = 0, copyTimer = null, copiedSelection = null;
  const copiedWords = text => { const lines = text.split(/\r?\n/).length; return lines > 1 ? `Copied ${lines} lines` : `Copied ${text.length} character${text.length === 1 ? '' : 's'}`; };
  async function copy(text) {
    const mine = ++copies;
    let failure = null;
    try { if (typeof clipboard?.writeText !== 'function') throw new Error('the clipboard is not available here'); await clipboard.writeText(text); }
    catch (error) { failure = error; }
    if (mine !== copies) return;
    if (!failure) { announce(copiedWords(text)); return; }
    const reason = String(failure?.message || '').replace(/\.$/, '') || 'no reason was given';
    if (copiedSelection === text) copiedSelection = null; // selecting it again tries again
    announce(`Could not copy: ${reason}`);
    say(`Could not copy the selection: ${reason}. Select the text again to retry.`, ERR);
  }
  // The assistant's commands: appended to the strip, never to the shell's screen. The newest stays in view.
  let mirrored = 0;
  function mirrorLine(className, text, command = false) {
    const body = q('#mirror-body'), line = document.createElement('div'); line.className = className; line.textContent = text; body.appendChild(line);
    while (body.children.length > 160) body.firstChild.remove();
    if (command) { mirrored++; q('#mirror-count').textContent = `· ${mirrored}`; }
    q('#mirror').hidden = false; body.scrollTop = body.scrollHeight;
  }
  q('#mirror-toggle').onclick = () => { const body = q('#mirror-body'), open = body.hidden; body.hidden = !open; q('#mirror-toggle').setAttribute('aria-expanded', String(open)); q('#mirror-toggle').title = open ? 'Collapse' : 'Expand'; q('#mirror-toggle').innerHTML = iconHtml(open ? 'chevron-down' : 'chevron-right', 12); };
  q('#mirror-clear').onclick = () => { q('#mirror-body').replaceChildren(); mirrored = 0; q('#mirror-count').textContent = ''; q('#mirror').hidden = true; term?.focus(); };
  const size = () => term ? { cols: term.cols, rows: term.rows } : { cols: 80, rows: 24 };

  function renderPath() {
    if (destroyed) return;
    const root = session?.cwd || ctx.folder();
    // The bar is redrawn when the shell starts, stops or exits; a button that had focus has it again afterwards.
    const focused = q('#path').contains(document.activeElement) ? document.activeElement.dataset?.act : null;
    const startLabel = session ? 'Restart the shell' : 'Start the shell';
    q('#path').innerHTML = `<span class="bw-muted">${iconHtml('terminal', 12)} ${session ? esc(session.shell) : 'Terminal'} · ${root ? esc(basename(root)) : 'no working folder (home)'}</span><div class="bw-spacer"></div>${search ? `<button type="button" class="bw-icon-button" data-act="find" title="Find (⌘F)" aria-label="Find in terminal" aria-keyshortcuts="Meta+F Control+F">${iconHtml('search', 12)}</button>` : ''}<button type="button" class="bw-icon-button" data-act="clear" title="Clear" aria-label="Clear the screen">${iconHtml('minus', 12)}</button><button type="button" class="bw-icon-button" data-act="restart" title="${startLabel}" aria-label="${startLabel}">${iconHtml('rotate-cw', 12)}</button>`;
    rename(nameOf());
    if (focused) q(`[data-act="${focused}"]`)?.focus();
    q('#path').title = root || '';
    if (q('[data-act="find"]')) q('[data-act="find"]').onclick = openSearch;
    q('[data-act="clear"]').onclick = () => { term?.clear(); term?.focus(); };
    q('[data-act="restart"]').onclick = async () => { askFocus(); await initializing; await start(true); };
  }

  async function start(restart = false) {
    if (starting) return starting;
    starting = (async () => {
      try {
        await ready;
        if (destroyed) return;
        // A stop that failed may still have landed: the old shell is neither running nor stopped for sure, so its
        // input is blocked and the name says so until Restart checks again.
        if (session && restart) {
          try { await api.term.stop(session); }
          catch (error) { uncertain = true; say(`Could not verify the old shell stopped: ${error.message}. Input is blocked; press Restart to check again.`, ERR); renderPath(); claim?.drop(); return; }
          session = null; uncertain = false;
          if (destroyed) return;
        }
        if (session) return;
        const next = await api.term.start(tab.id, ctx.folder(), ctx.chatId, size());
        if (destroyed) { await api.term.stop(next); return; }
        session = next; uncertain = false; startFailed = false;
        say(`${session.shell} in ${session.cwd}`);
      } catch (error) {
        // Only a start refused before anything launched (main/terminal.js, terminal_not_started) proves no shell
        // runs. Any other failure may have come after the shell launched, with its cleanup unverified: the name
        // says so and input stays blocked until Start checks again.
        const clean = errorCode(error) === 'terminal_not_started';
        if (!clean) { uncertain = true; startFailed = true; }
        say(`Could not start a shell: ${errorText(error).replace(/\.$/, '')}${clean ? '' : '. It may still be running; press Start to check again.'}`, ERR);
      }
      renderPath(); takeFocus();
    })();
    try { await starting; } finally { starting = null; }
  }

  const off = api.term.onData(event => {
    if (event.id !== tab.id || event.chatId !== ctx.chatId || destroyed || !session || event.sessionId !== session.sessionId) return;
    if (event.type === 'data') term?.write(event.data);
    else if (event.type === 'uncertain') { uncertain = true; say(`shutdown unverified: ${event.error}; retry stopping before continuing`, ERR); }
    else if (event.type === 'exit') { say(`shell exited${event.code != null ? ' with code ' + event.code : ''}${event.error ? ': ' + event.error : ''}`); if (event.verified === true) { session = null; uncertain = false; renderPath(); } }
  });

  // Search: ⌘F opens the bar; Enter and Shift+Enter step; Escape closes and returns focus to the shell.
  const openSearch = () => { if (!search) return; q('#search').hidden = false; q('#search-q').focus(); q('#search-q').select(); };
  const closeSearch = () => { q('#search').hidden = true; search?.clearDecorations?.(); term?.focus(); };
  q('#search-q').addEventListener('input', () => { if (q('#search-q').value) search?.findNext(q('#search-q').value, { incremental: true, decorations: { matchOverviewRuler: '#a9c787', activeMatchColorOverviewRuler: '#e2ca93' } }); });
  q('#search-q').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.shiftKey ? search?.findPrevious(q('#search-q').value) : search?.findNext(q('#search-q').value); } else if (e.key === 'Escape') { e.preventDefault(); closeSearch(); } });
  q('#search-prev').onclick = () => search?.findPrevious(q('#search-q').value);
  q('#search-next').onclick = () => search?.findNext(q('#search-q').value);
  q('#search-close').onclick = closeSearch;

  ready.then(created => {
    if (destroyed) { created.term.dispose(); return; }
    ({ term, fit, search } = created); themeOf = created.theme || null;
    // The emulator opens into a box without padding, so its fit measures exactly the space it may draw in.
    created.open(q('#surface'));
    term.onData(data => { if (session && !uncertain) api.term.write(session, data).catch(error => say(error.message, ERR)); });
    term.onResize(({ cols, rows }) => { if (session) api.term.resize(session, cols, rows).catch(() => {}); });
    // Copy on select, like a terminal: a selection made with the mouse lands on the clipboard.
    term.onSelectionChange(() => {
      clearTimeout(copyTimer); copyTimer = null;
      const text = term.getSelection();
      if (!text) { copiedSelection = null; return; }
      copyTimer = setTimeout(() => { copyTimer = null; const settled = term.getSelection(); if (settled && settled !== copiedSelection) { copiedSelection = settled; copy(settled); } }, copyDelay);
    });
    // Off macOS the terminal follows Windows Terminal: Ctrl+V (and Ctrl+Shift+V) pastes, Ctrl+C copies when text is
    // selected and interrupts when none is, Ctrl+Shift+C always copies. On macOS ⌘C and ⌘V are the system's own.
    // The emulator's own paste wraps the text in bracketed-paste marks when the shell asked for them.
    const paste = async () => { try { const text = await clipboard?.readText(); if (!text) return; console.debug(`[terminal] paste: ${text.length} characters, session ${session ? 'live' : 'none'}`); if (typeof term.paste === 'function') term.paste(text); else if (session && !uncertain) await api.term.write(session, text); } catch (error) { say(`Could not paste: ${error.message}`, ERR); } };
    const taken = e => {
      if (e.type !== 'keydown') return false;
      const key = (e.key || '').toLowerCase(), mod = e.metaKey || e.ctrlKey;
      if (mod && !e.altKey && key === 'f') { openSearch(); return true; }
      if (e.metaKey && !e.altKey && key === 'k') { term.clear(); return true; }
      if (platform !== 'darwin' && e.ctrlKey && !e.altKey && !e.metaKey) {
        if (key === 'v') { e.preventDefault?.(); paste(); return true; }
        if (key === 'c' && (e.shiftKey || term.getSelection())) { e.preventDefault?.(); const text = term.getSelection(); if (text) copy(text); term.clearSelection?.(); return true; }
      }
      return false;
    };
    // xterm.js reads the handler's answer as "shall I handle it": a key the tab took is answered false.
    term.attachCustomKeyEventHandler(e => !taken(e));
    observer = new ResizeObserver(() => { if (pane.hidden || !q('#term').offsetWidth) return; try { fit.fit(); } catch {} });
    observer.observe(q('#term'));
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', created.retheme);
    new MutationObserver(created.retheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    renderPath();
  }).catch(error => { q('#term').textContent = 'The terminal emulator could not start: ' + error.message; });

  askFocus();
  const initializing = api.term.status(tab.id, ctx.chatId).then(async result => {
    checked = true;
    if (destroyed) return;
    await ready;
    if (destroyed) return;
    if (result.state === 'new') await start();
    else if (result.state === 'running') { claim?.drop(); session = result.session; say(`${session.shell} in ${session.cwd} (still running)`); renderPath(); api.term.resize(session, size().cols, size().rows).catch(() => {}); }
    else {
      claim?.drop(); uncertain = result.state !== 'stopped'; session = result.session || null; renderPath();
      say(uncertain ? 'Previous shell shutdown is unverified. Use Start to check again; input is blocked.' : 'Previous shell stopped; its process tree is verified closed. Press Start to open a new shell.', uncertain ? ERR : DIM);
    }
  }).catch(error => { checked = true; claim?.drop(); if (destroyed) return; uncertain = true; say(`Could not verify the previous shell: ${error.message}`, ERR); rename(nameOf()); });

  return {
    el: pane, type: 'terminal', tab,
    // The assistant's commands in this chat, mirrored as they run.
    agentEvent(event) {
      if (event.type === 'tool_start' && event.tool === 'Bash') mirrorLine('bw-term-agent', `▶ assistant $ ${event.input?.command || ''}`, true);
      else if (event.type === 'tool_result' && event.tool === 'Bash') { const text = String(event.output ?? event.preview ?? '').replace(/\s+$/, ''); if (text) mirrorLine('bw-term-agent-out', text.length > 4000 ? '…' + text.slice(-4000) : text); if (event.ok === false) mirrorLine('bw-term-agent-err', '[failed]'); }
    },
    // The strip's text, for tests and the assistant.
    mirror: () => [...q('#mirror-body').children].map(node => node.textContent).join('\n'),
    // What the terminal shows, for tests and the assistant: logical lines. A line the emulator wrapped at the pane's
    // edge continues the one before it, so a narrow pane reads the same as a wide one; trailing blanks are dropped.
    text() {
      if (!term) return '';
      const b = term.buffer.active, lines = [];
      for (let i = 0; i < b.length; i++) { const line = b.getLine(i); if (!line) continue; const piece = line.translateToString(false); if (line.isWrapped && lines.length) lines[lines.length - 1] += piece; else lines.push(piece); }
      const out = lines.map(line => line.trimEnd()); while (out.length && !out.at(-1)) out.pop(); return out.join('\n');
    },
    session: () => session, terminal: () => term, theme: () => themeOf?.() || null,
    refresh() { renderPath(); try { fit?.fit(); } catch {} },
    navigate() { renderPath(); },
    savePosition() {},
    focus() { term?.focus(); },
    async beforeClose() {
      await initializing;
      if (starting) await starting;
      if (!session) {
        if (!uncertain) return true;
        try { const result = await api.term.status(tab.id, ctx.chatId); uncertain = !['new', 'stopped'].includes(result.state); if (uncertain) say('Previous shell shutdown is still unverified. Retry Start to check again before closing.', ERR); return !uncertain; }
        catch (error) { say(`Shutdown is still unverified: ${error.message}`, ERR); return false; }
      }
      try { await api.term.stop(session); session = null; uncertain = false; return true; }
      catch (error) { uncertain = true; say(`Could not verify shutdown: ${error.message}. The tab remains open.`, ERR); return false; }
    },
    destroy() { destroyed = true; claim?.drop(); clearTimeout(copyTimer); off(); observer?.disconnect(); if (session) api.term.stop(session).catch(() => {}); try { term?.dispose(); } catch {} pane.remove(); },
  };
}
