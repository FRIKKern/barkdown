// A picture of one element keeps a margin of the page around it. Playwright cuts an element's picture at the
// element's own box, so a focus ring drawn outside the box (2 px outline + 2 px offset), or a shadow, is cut off
// whenever the element is as wide as its parent: the Token field in Settings › Cloud sync came out with its ring
// missing at the left and right (backlog 139). The screenshot check (lib/playwright.mjs) takes every element's
// picture as a picture of the page around it instead: MARGIN px wider on every side, cut at the page's edges.
// Call sites stay as they are: locator.screenshot() and elementHandle.screenshot() get the margin wherever they
// are written.

// CSS px on every side: a 4 px focus ring with 4 px of page to spare.
export const MARGIN = 8;

// Where the page is scrolled and how big it is, read in the page (passed to page.evaluate, so it uses only the
// page's own globals). The size is Playwright's own full-page size, so the clip below and Playwright agree.
export function pageExtent() {
  const d = document.documentElement, b = document.body || d;
  return {
    scrollX: window.scrollX, scrollY: window.scrollY,
    width: Math.max(b.scrollWidth, d.scrollWidth, b.offsetWidth, d.offsetWidth, b.clientWidth, d.clientWidth),
    height: Math.max(b.scrollHeight, d.scrollHeight, b.offsetHeight, d.offsetHeight, b.clientHeight, d.clientHeight),
  };
}

// The clip for an element's picture, in page (document) CSS px and whole pixels: the element's box (as
// elementHandle.boundingBox() gives it, relative to the viewport) moved by the page's scroll, widened by `margin`
// on every side, then cut at the page's edges. null when nothing of it is on the page.
export function marginClip(box, extent, margin = MARGIN) {
  if (!box || !(box.width > 0) || !(box.height > 0)) return null;
  const left = Math.max(0, Math.floor(box.x + extent.scrollX) - margin);
  const top = Math.max(0, Math.floor(box.y + extent.scrollY) - margin);
  const right = Math.min(extent.width, Math.ceil(box.x + extent.scrollX + box.width) + margin);
  const bottom = Math.min(extent.height, Math.ceil(box.y + extent.scrollY + box.height) + margin);
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// The screenshot call to send in place of an element's: [target, params]. The element is brought into view first,
// as Playwright does for an element's picture; then the page is taken whole-page with the margin clip, so a part
// of the margin below the fold is still painted. An element with no box is left to Playwright, whose own error
// ("not visible", "0 width") is the right one.
export async function withMargin(element, page, params, margin = MARGIN) {
  await element.scrollIntoViewIfNeeded({ timeout: params.timeout });
  const clip = marginClip(await element.boundingBox(), await page.evaluate(pageExtent), margin);
  return clip ? [page, { ...params, fullPage: true, clip }] : [element, params];
}
