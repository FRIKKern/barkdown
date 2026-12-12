// Every frame of the visual tour (visual-capture.mjs) is taken with the page held still, so the same step paints
// the same pixels on every host (backlog 140). Two things moved between runs on the same commit:
// - the pointer. A hover style, or quick open's selected row, which follows pointermove (renderer/src/index.js,
//   renderPalette), showed wherever the pointer happened to be. On a Mac the window is real and the system
//   cursor reaches it too, outside Playwright's mouse: workspace/quick-open came out with "Website" selected in
//   one run and "Interaction notes" in the next, 2 009 px apart, on two unrelated PRs.
// - quick open's selected row. It is whatever the last pointermove chose, not the first hit.
// holdFrame turns off pointer hit-testing for the whole page (no element is hovered and no pointermove reaches
// one, whatever the system cursor does), parks Playwright's pointer at the window's corner, and has quick open
// select its first hit the way the app does when the query changes. releaseFrame gives the page its pointer back
// before the next step acts. Nothing here changes the app; the style exists only between the two calls.

export const STILL_STYLE_ID = 'bw-visual-still';
// The corner of the window. With hit-testing off it hovers nothing; it is a fixed place in every viewport.
export const PARK = Object.freeze({ x: 0, y: 0 });

// In the page (passed to page.evaluate, so it uses only its argument and the page's own globals).
export function stillPointer(id) {
  if (document.getElementById(id)) return;
  const style = document.createElement('style');
  style.id = id;
  style.textContent = '*,*::before,*::after{pointer-events:none!important}';
  (document.head || document.documentElement).append(style);
}
export function releasePointer(id) { document.getElementById(id)?.remove(); }

// Quick open, when it is open: fire the input event its query field fires when typed in. The app's listener
// sets the selection to the first hit and renders the list again (renderer/src/index.js, paletteInput 'input').
// The query itself is left as it is. Returns whether quick open was open.
export function firstQuickOpenHit() {
  const palette = document.getElementById('bw-palette'), input = document.getElementById('bw-palette-input');
  if (!palette || palette.hidden || !input) return false;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}
// Whether quick open is closed, or open with its first hit (and only that one) selected.
export function quickOpenOnFirstHit() {
  const palette = document.getElementById('bw-palette'), list = document.getElementById('bw-palette-list');
  if (!palette || palette.hidden || !list) return true;
  return [...list.querySelectorAll('[data-palette]')].every((option, n) => option.getAttribute('aria-selected') === String(n === 0));
}
// The list scrolled to its top, so the group heading above the first hit shows the same in every run.
export function quickOpenAtTop() {
  const list = document.getElementById('bw-palette-list');
  if (list) list.scrollTop = 0;
}

export async function holdFrame(page) {
  await page.evaluate(stillPointer, STILL_STYLE_ID);
  await page.mouse.move(PARK.x, PARK.y);
  if (await page.evaluate(firstQuickOpenHit)) {
    await page.waitForFunction(quickOpenOnFirstHit, null, { timeout: 5000 });
    await page.evaluate(quickOpenAtTop);
  }
}

export async function releaseFrame(page) {
  await page.evaluate(releasePointer, STILL_STYLE_ID);
}
