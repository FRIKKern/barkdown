// Website work tab: a real <webview> with an address bar, navigation history and an external-open fallback.
// The partition's manners (user agent, permissions, popups, new-tab links) live in main/browser-session.js;
// the address bar suggests places imported from Chrome (main/chrome-import.js).
import { el, esc, iconHtml, toast } from '../ui.js';
import { state } from '../state.js';
import { clipPage, clipMarkdown } from '../../../shared/clip.js';

const api = window.barkdown;

function normaliseUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^[a-z]+:\/\//i.test(raw)) return /^https?:\/\//i.test(raw) ? raw : null;
  if (/^[\w.-]+\.[a-z]{2,}(?:[/:?#].*)?$/i.test(raw) || raw.startsWith('localhost')) return 'https://' + raw;
  return 'https://duckduckgo.com/?q=' + encodeURIComponent(raw);
}

// A page that did not load, in words: what happened to which site, and what the person can do about it.
// `code` and `description` are Chromium's (did-fail-load's errorCode and errorDescription, e.g. -105 and
// ERR_NAME_NOT_RESOLVED); the code is never shown. `again` is true when Try again failed the same way.
export function loadFailureText(code, description, url, { again = false } = {}) {
  let host = '';
  try { host = new URL(url).host; } catch {}
  const site = host || 'The page';
  const n = Number(code);
  const plain = String(description || '').replace(/^net::/, '').replace(/^ERR_/, '').replace(/_/g, ' ').toLowerCase().trim();
  let title, advice;
  if (n === -106) { title = `You are offline, so ${host || 'the page'} could not be opened.`; advice = 'Connect to the internet, then press Try again.'; }
  else if (n === -105 || n === -137) { title = `${site} could not be found.`; advice = 'Check the address for typos, or press Try again if your connection just came back.'; }
  else if (n === -102) { title = `${site} refused the connection.`; advice = 'If it is a site you run on this computer, start it, then press Try again.'; }
  else if (n === -7 || n === -118) { title = `${site} took too long to answer.`; advice = 'Press Try again, or open it in your browser.'; }
  else if ([-21, -100, -101, -103, -104, -109, -324].includes(n)) { title = `The connection to ${host || 'the page'} was cut off.`; advice = 'Press Try again.'; }
  else if (n === -107 || (n <= -200 && n > -300)) { title = `${site} could not prove it is the site it says it is, so Barkdown did not open it.`; advice = 'Check the address. Open it in your browser if you want to look more closely.'; }
  else if (n === -20) { title = `Barkdown's ad and tracker blocker stopped ${host || 'this page'}.`; advice = 'Allow ads on this site with the shield in the address bar, or open it in your browser.'; }
  else if (n === -310) { title = `${site} kept sending the page somewhere else, and it never arrived.`; advice = 'Open it in your browser, where you may be signed in.'; }
  else { title = `${site} could not be opened${plain ? ` (${plain})` : ''}.`; advice = 'Press Try again, or open it in your browser.'; }
  return { title: again ? 'Still not loaded. ' + title : title, advice };
}

export function mountWebsite(tab, host, ctx) {
  const pane = el(`<div class="bw-pane bw-web-pane"><form class="bw-browserbar" id="bar"><button type="button" data-nav="back" title="Back"><i data-lucide="arrow-left"></i></button><button type="button" data-nav="forward" title="Forward"><i data-lucide="arrow-right"></i></button><button type="button" data-nav="reload" title="Reload"><i data-lucide="rotate-cw"></i></button><input id="address" aria-label="Website address" spellcheck="false" autocomplete="off" aria-autocomplete="list" aria-controls="suggest" aria-expanded="false"><span class="bw-preview-label" id="status"></span><button type="button" id="shield" class="bw-shield" hidden></button><button type="button" id="zoom" class="bw-zoom" title="Zoom (⌘= / ⌘− / ⌘0 resets)" hidden></button><button type="button" id="clip" title="Save to notes" aria-label="Save to notes"><i data-lucide="notebook-pen"></i></button><button type="button" data-nav="external" title="Open in your browser"><i data-lucide="external-link"></i></button><ul class="bw-suggest" id="suggest" role="listbox" hidden></ul></form><div class="bw-find bw-webfind" id="find" hidden><input id="find-q" aria-label="Find in page" placeholder="Find in page"><span class="bw-find-count" id="find-count"></span><button type="button" id="find-prev" title="Previous (Shift+Enter)">${iconHtml('arrow-left', 12)}</button><button type="button" id="find-next" title="Next (Enter)">${iconHtml('arrow-right', 12)}</button><button type="button" id="find-close" title="Close (Escape)">${iconHtml('x', 12)}</button></div><div class="bw-menu bw-context-menu" id="context" hidden></div><div class="bw-error" id="error" hidden></div><div class="bw-webview"><webview id="view" allowpopups partition="${'persist:barkdown-web-' + esc(state.profileId || 'app') + (tab.agent ? '-agent' : '')}"></webview></div></div>`);
  host.appendChild(pane);
  const q = s => pane.querySelector(s);
  const view = q('#view');
  const address = q('#address');
  let ready = false, destroyed = false;

  // One line under the bar says what went wrong (a page that did not load, a page process that stopped, an
  // address that cannot open here): one message at a time, read out as an alert, with the buttons that act on
  // it. The same failure reported twice draws (and is announced) once.
  const errorBox = q('#error');
  errorBox.setAttribute('role', 'alert');
  let errorKey = '', retrying = false, navTarget = '';
  const sameUrl = (a, b) => { try { return new URL(a).href === new URL(b).href; } catch { return a === b; } };
  const clearError = () => {
    errorBox.hidden = true; errorBox.replaceChildren(); errorKey = ''; retrying = false;
    address.removeAttribute('aria-invalid'); address.removeAttribute('aria-describedby');
  };
  const showError = ({ key, title, advice, actions = [], field = null }) => {
    if (destroyed || (key === errorKey && !errorBox.hidden && !retrying)) return;
    // A redraw keeps focus on the button the person was on (Try again that failed again), never takes it.
    const focusedAct = errorBox.contains(document.activeElement) ? document.activeElement.dataset.act : null;
    errorKey = key; retrying = false;
    const text = document.createElement('p'); text.className = 'bw-load-error-text'; text.id = `web-error-${tab.id || 'tab'}`;
    const strong = document.createElement('strong'); strong.textContent = title;
    text.append(strong, advice ? ' ' + advice : '');
    const row = document.createElement('div'); row.className = 'bw-load-error-actions';
    for (const [act, label, run] of actions) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'bw-btn'; button.dataset.act = act; button.textContent = label;
      button.onclick = () => { if (!destroyed && button.getAttribute('aria-disabled') !== 'true') run(button); };
      row.append(button);
    }
    errorBox.replaceChildren(text, ...(actions.length ? [row] : []));
    errorBox.hidden = false;
    if (field) { field.setAttribute('aria-invalid', 'true'); field.setAttribute('aria-describedby', text.id); }
    else { address.removeAttribute('aria-invalid'); address.removeAttribute('aria-describedby'); }
    if (focusedAct) errorBox.querySelector(`[data-act="${focusedAct}"]`)?.focus();
  };
  // Try again (and Reload) stay where they are while the page loads; focus moves to the page only once it
  // has loaded, and only if it is still on the button (the person may have gone elsewhere meanwhile).
  const markRetrying = button => { retrying = true; button.setAttribute('aria-disabled', 'true'); button.textContent = button.dataset.act === 'reload' ? 'Reloading…' : 'Trying again…'; };
  const loadAgain = (url, button) => { markRetrying(button); navTarget = url; if (ready) view.loadURL(url).catch(() => {}); else view.setAttribute('src', url); };
  // Open in your browser cannot tell whether the browser opened, so it never says it did; if the request
  // itself failed, the line says the browser may not have opened and where the address is.
  const openOutside = (url, button) => {
    Promise.resolve().then(() => api.app.openExternal(url)).catch(() => {
      if (destroyed || !button.isConnected) return;
      const text = errorBox.querySelector('.bw-load-error-text');
      const strong = document.createElement('strong'); strong.textContent = 'Barkdown could not tell whether your browser opened the page.';
      text.replaceChildren(strong, ' If it did not, copy the address from the bar above and paste it into your browser.');
    });
  };
  const failureActions = url => [['retry', 'Try again', b => loadAgain(url, b)], ['external', 'Open in your browser', b => openOutside(url, b)]];

  function go(value) {
    const url = normaliseUrl(value);
    if (!url) { showError({ key: 'address', title: 'Only web addresses (http or https) open here.', advice: 'Type an address such as example.com, or words to search for.', field: address }); return; }
    clearError();
    navTarget = url;
    tab.url = url;
    address.value = url;
    ctx.tabChanged(tab);
    if (ready) view.loadURL(url).catch(() => {}); else view.setAttribute('src', url);
  }

  q('#bar').onsubmit = e => { e.preventDefault(); hideSuggestions(); go(address.value); };
  // Suggestions from the imported places: typed addresses and titles, best first; arrows choose, Enter goes.
  const suggest = q('#suggest'); let suggestions = [], selected = -1, suggestTimer = null, suggestSeq = 0;
  const hideSuggestions = () => { suggest.hidden = true; suggest.innerHTML = ''; suggestions = []; selected = -1; address.setAttribute('aria-expanded', 'false'); };
  const renderSuggestions = () => {
    if (!suggestions.length) return hideSuggestions();
    suggest.innerHTML = suggestions.map((s, i) => `<li role="option" data-index="${i}" aria-selected="${i === selected}">${iconHtml(s.bookmark ? 'star' : 'history', 12)}<span class="bw-suggest-title">${esc(s.title || s.url)}</span><span class="bw-suggest-url">${esc(s.url)}</span></li>`).join('');
    suggest.style.left = address.offsetLeft + 'px'; suggest.style.width = address.offsetWidth + 'px'; // under the input, whatever the bar's layout
    suggest.hidden = false; address.setAttribute('aria-expanded', 'true');
    suggest.querySelectorAll('li').forEach(li => { li.onmousedown = e => { e.preventDefault(); hideSuggestions(); go(suggestions[Number(li.dataset.index)].url); }; });
  };
  address.addEventListener('input', () => {
    if (errorKey === 'address') clearError();
    const value = address.value; clearTimeout(suggestTimer);
    if (!value.trim()) return hideSuggestions();
    const seq = ++suggestSeq;
    suggestTimer = setTimeout(() => api.browser.suggest(value).then(list => { if (seq !== suggestSeq) return; suggestions = list; selected = -1; renderSuggestions(); }).catch(() => hideSuggestions()), 60);
  });
  address.addEventListener('keydown', e => {
    if (suggest.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); selected = (selected + (e.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length; renderSuggestions(); address.value = suggestions[selected].url; }
    else if (e.key === 'Escape') { hideSuggestions(); }
  });
  address.addEventListener('blur', () => setTimeout(hideSuggestions, 120));
  // Find in page: the webview searches, the bar counts. Zoom: five steps either way, ⌘0 resets.
  const findBar = q('#find'), findInput = q('#find-q'), findCount = q('#find-count');
  const openFind = () => { findBar.hidden = false; findInput.focus(); findInput.select(); if (findInput.value) view.findInPage(findInput.value); };
  const closeFind = () => { findBar.hidden = true; findCount.textContent = ''; if (ready) view.stopFindInPage('clearSelection'); };
  findInput.addEventListener('input', () => { if (!ready) return; if (findInput.value) view.findInPage(findInput.value); else { view.stopFindInPage('clearSelection'); findCount.textContent = ''; } });
  findInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); if (findInput.value && ready) view.findInPage(findInput.value, { forward: !e.shiftKey, findNext: true }); } else if (e.key === 'Escape') { e.preventDefault(); closeFind(); } });
  q('#find-prev').onclick = () => { if (findInput.value && ready) view.findInPage(findInput.value, { forward: false, findNext: true }); };
  q('#find-next').onclick = () => { if (findInput.value && ready) view.findInPage(findInput.value, { forward: true, findNext: true }); };
  q('#find-close').onclick = closeFind;
  view.addEventListener('found-in-page', e => { const r = e.result; findCount.textContent = r.matches ? `${r.activeMatchOrdinal} of ${r.matches}` : (findInput.value ? 'No matches' : ''); });
  const ZOOM = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
  let zoomIndex = 4;
  const zoomTo = index => { zoomIndex = Math.max(0, Math.min(ZOOM.length - 1, index)); if (ready) view.setZoomFactor(ZOOM[zoomIndex]); tab.zoom = ZOOM[zoomIndex]; const z = q('#zoom'); z.hidden = zoomIndex === 4; z.textContent = Math.round(ZOOM[zoomIndex] * 100) + '%'; ctx.tabChanged(tab); };
  q('#zoom').onclick = () => zoomTo(4);
  // Shortcuts, whether the key lands in the page (forwarded by main) or in the bar.
  const shortcut = key => { if (key === 'cmd+f') openFind(); else if (key === 'cmd+l') { address.focus(); address.select(); } else if (key === 'cmd+=' ) zoomTo(zoomIndex + 1); else if (key === 'cmd+-') zoomTo(zoomIndex - 1); else if (key === 'cmd+0') zoomTo(4); else if (key === 'Escape') { if (!findBar.hidden) closeFind(); hideContextMenu(); } };
  pane.addEventListener('keydown', e => { if (e.target === findInput && e.key !== 'Escape') return; const k = e.key.toLowerCase(); if ((e.metaKey || e.ctrlKey) && !e.altKey && ['f', 'l', '=', '+', '-', '0'].includes(k)) { e.preventDefault(); e.stopPropagation(); shortcut('cmd+' + (k === '+' ? '=' : k)); } else if (e.key === 'Escape' && (!findBar.hidden || !q('#context').hidden)) { e.preventDefault(); shortcut('Escape'); } }, true);
  // The context menu: what the page offered at the point (a link, an image, a selection, a field) plus the browser's own.
  const menu = q('#context');
  const hideContextMenu = () => { menu.hidden = true; menu.innerHTML = ''; };
  const contextMenu = detail => {
    const items = [];
    if (detail.linkURL) items.push(['Open link in a new tab beside', () => ctx.openBeside?.(detail.linkURL, tab)], ['Copy link', () => navigator.clipboard.writeText(detail.linkURL)]);
    if (detail.mediaType === 'image' && detail.srcURL) items.push(['Open image in a new tab beside', () => ctx.openBeside?.(detail.srcURL, tab)], ['Copy image address', () => navigator.clipboard.writeText(detail.srcURL)]);
    if (detail.selectionText) items.push(['Copy', () => view.copy()], ['Save selection as a note', () => saveToNotes(true)], ['Copy selection as Markdown', () => copyMarkdown(true)]);
    if (detail.isEditable) items.push(['Paste', () => view.paste()]);
    items.push(['Back', () => view.canGoBack() && view.goBack()], ['Forward', () => view.canGoForward() && view.goForward()], ['Reload', () => view.reload()], ['Save page as a note', () => saveToNotes(false)], ['Copy page as Markdown', () => copyMarkdown(false)], ['Save page as Markdown file…', () => saveMarkdownFile()], ['Open in your browser', () => tab.url && api.app.openExternal(tab.url)]);
    menu.innerHTML = items.map(([label], i) => `<button type="button" data-item="${i}">${esc(label)}</button>`).join('');
    menu.querySelectorAll('[data-item]').forEach(b => { b.onclick = () => { hideContextMenu(); items[Number(b.dataset.item)][1](); }; });
    const box = view.getBoundingClientRect(), paneBox = pane.getBoundingClientRect();
    menu.hidden = false;
    menu.style.left = Math.min(box.left - paneBox.left + detail.x, paneBox.width - menu.offsetWidth - 8) + 'px';
    menu.style.top = Math.min(box.top - paneBox.top + detail.y, paneBox.height - menu.offsetHeight - 8) + 'px';
    menu.querySelector('button')?.focus();
  };
  pane.addEventListener('mousedown', e => { if (!menu.hidden && !menu.contains(e.target)) hideContextMenu(); });
  // Save to notes: the page (or the selection) becomes a Paper note beside the chat. The owner (index.js)
  // checks the library, keeps the creation intent and reports; this tab only captures what is on screen.
  const clipButton = q('#clip');
  const capture = async selection => {
    const url = (ready && view.getURL()) || tab.url;
    if (!url || !/^https?:/i.test(url) || !ready || view.dataset.gone) throw new Error('Open a page and let it load before saving it to notes.');
    let timer;
    // Main reads the page in an isolated world and caps what comes back (main/page-capture.js).
    const result = await Promise.race([api.browser.capture(view.getWebContentsId(), selection),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The page did not answer in time. Nothing was saved; try again once it has loaded.')), 15000); })]).finally(() => clearTimeout(timer));
    if (!result || result.loading) throw new Error('The page is still loading. Save it again when it has loaded.');
    if (selection && !String(result.selectionHtml || '').trim()) throw new Error('Select some text on the page first.');
    return clipPage({ html: String(result.html || ''), url: result.url || url, selectionHtml: selection ? String(result.selectionHtml) : null, parse: html => new DOMParser().parseFromString(html, 'text/html') });
  };
  const saveToNotes = async selection => {
    if (clipButton.disabled) return;
    clipButton.disabled = true; clipButton.setAttribute('aria-busy', 'true');
    try { await ctx.saveClip?.(() => capture(selection), tab); }
    finally { clipButton.disabled = false; clipButton.removeAttribute('aria-busy'); }
  };
  clipButton.onclick = () => saveToNotes(false);
  // The same capture as Markdown text: to the clipboard, or to the one .md file picked in the save dialog.
  const copyMarkdown = async selection => {
    try { await navigator.clipboard.writeText(clipMarkdown(await capture(selection))); toast(selection ? 'Selection copied as Markdown' : 'Page copied as Markdown'); }
    catch (error) { toast(error.message || String(error), 'error'); }
  };
  const saveMarkdownFile = async () => {
    try { const clip = await capture(false); const result = await api.browser.exportMarkdown({ title: clip.title, markdown: clipMarkdown(clip) }); if (result?.filePath) toast('Saved to ' + result.filePath); }
    catch (error) { toast(error.message || String(error), 'error'); }
  };
  // The shield: how many ads and trackers were blocked on this page, and the switch for this site.
  const shield = q('#shield'); let blockedCount = 0;
  const siteHost = () => { try { return new URL(tab.url || '').hostname; } catch { return ''; } };
  const renderShield = () => { const allow = state.settings?.browser?.blocking?.allow || [], enabled = state.settings?.browser?.blocking?.enabled !== false, h = siteHost(); const allowed = allow.includes(h); shield.hidden = !enabled || !h; shield.dataset.allowed = String(allowed); shield.textContent = allowed ? 'ads on' : `${blockedCount} blocked`; shield.title = allowed ? `Ads and trackers are allowed on ${h}. Click to block them again.` : `${blockedCount} ads and trackers blocked on this page. Click to allow them on ${h}.`; };
  shield.onclick = async () => { const h = siteHost(); if (!h) return; const allow = new Set(state.settings?.browser?.blocking?.allow || []); if (allow.has(h)) allow.delete(h); else allow.add(h); state.settings = await api.settings.set({ browser: { blocking: { allow: [...allow] } } }); renderShield(); if (ready) view.reload(); };
  // The count is the main process's, per page (it starts again on navigation); what was blocked before the page
  // was ready is asked for at dom-ready.
  const blocked = detail => { if (detail.webContentsId === (ready ? view.getWebContentsId() : null)) { blockedCount = detail.count; renderShield(); } };
  const unBlocked = api.browser.onBlocked(blocked);
  pane.querySelectorAll('[data-nav]').forEach(b => {
    b.onclick = () => {
      const action = b.dataset.nav;
      if (action === 'external') { if (tab.url) api.app.openExternal(tab.url); return; }
      if (!ready) return;
      if (action === 'back' && view.canGoBack()) view.goBack();
      if (action === 'forward' && view.canGoForward()) view.goForward();
      if (action === 'reload') view.reload();
    };
  });
  // Every webview event is ignored once the tab is closed: no tab writes, no messages, no focus moves.
  const on = (name, handler) => view.addEventListener(name, e => { if (!destroyed) handler(e); });
  on('dom-ready', () => { ready = true; api.browser.blockedCount(view.getWebContentsId()).then(count => { if (destroyed) return; blockedCount = count; renderShield(); }, () => {}); if (tab.zoom && tab.zoom !== 1) { const i = ZOOM.indexOf(tab.zoom); if (i >= 0) zoomTo(i); } renderShield(); window.__barkdown?.pushBrowserTabs?.(); });
  on('did-start-loading', () => { q('#status').textContent = 'Loading…'; });
  on('did-stop-loading', () => { q('#status').textContent = ''; });
  // The page the tab is going to now: a failure for any other address is an old one and is not shown.
  on('did-start-navigation', e => { if (e.isMainFrame && !e.isInPlace && e.url) navTarget = e.url; });
  on('did-redirect-navigation', e => { if (e.isMainFrame && !e.isInPlace && e.url) navTarget = e.url; });
  on('did-navigate', e => {
    tab.url = e.url; address.value = e.url; navTarget = e.url;
    if (!errorBox.hidden) {
      const wasOnError = errorBox.contains(document.activeElement);
      clearError();
      if (wasOnError) view.focus();
    }
    renderShield(); ctx.tabChanged(tab);
  });
  on('did-navigate-in-page', e => { if (e.isMainFrame) { tab.url = e.url; address.value = e.url; ctx.tabChanged(tab); } });
  on('page-title-updated', e => { tab.title = e.title || tab.title; ctx.tabChanged(tab); });
  on('did-fail-load', e => {
    if (e.errorCode === -3 || !e.isMainFrame) return;
    const url = e.validatedURL || tab.url || '';
    if (navTarget && url && !sameUrl(url, navTarget)) return;
    const again = retrying && errorKey === `load ${url}`;
    showError({ key: `load ${url}`, ...loadFailureText(e.errorCode, e.errorDescription, url, { again }), actions: failureActions(url) });
  });
  // A page whose process died leaves a grey view: say so, and offer the reload a browser would.
  on('render-process-gone', e => {
    const reason = e.details?.reason || 'crashed';
    view.dataset.gone = reason;
    const title = reason === 'oom' ? 'This page stopped: it ran out of memory.' : reason === 'killed' ? 'This page stopped: something on this computer ended it.' : 'This page stopped working.';
    showError({ key: 'gone', title, advice: 'Press Reload to load it again.', actions: [['reload', 'Reload', b => { markRetrying(b); delete view.dataset.gone; view.reload(); }]] });
  });
  on('new-window', e => { view.loadURL(e.url).catch(() => {}); });

  address.value = tab.url || '';
  // A new empty tab puts the caret in the address, unless the person has gone elsewhere in the meantime.
  let focusTimer = null;
  if (tab.url) { navTarget = tab.url; view.setAttribute('src', tab.url); }
  else focusTimer = setTimeout(() => { const active = document.activeElement; if (!destroyed && (!active || active === document.body || pane.contains(active))) address.focus(); }, 50);

  return {
    el: pane,
    type: 'web',
    tab,
    navigate(url) { if (url) go(url); },
    webContentsId() { try { return ready ? view.getWebContentsId() : null; } catch { return null; } },
    shortcut, contextMenu,
    savePosition() {},
    focus() { if (!tab.url) address.focus(); },
    refresh() {},
    destroy() { destroyed = true; clearTimeout(focusTimer); clearTimeout(suggestTimer); unBlocked(); pane.remove(); },
  };
}
