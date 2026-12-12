// The status GIF, encoded in Node: the visual host has no ImageMagick, so `npm run shots` needs no
// external image tool. gifenc writes the file and picks each frame's 256-colour palette; it has no
// dithering, and an undithered palette turns the Quick Open shadow into broad false concentric bands.
// So each frame is mapped onto its palette here with Floyd–Steinberg error diffusion, which is what the
// earlier `magick -dither FloydSteinberg -colors 256` call did. The flat UI colours that cover most of a
// frame join the palette exactly, so plain surfaces stay plain and only gradients carry dither texture.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { GIFEncoder, quantize } = require('gifenc');

const COLORS = 256;
// A colour covering at least this share of a frame is a UI surface, not a gradient step: keep it exact.
const FLAT_SHARE = 0.002;
const MAX_FLAT = 64;

// GIF delays are centiseconds; this matches the former `-delay max(1, round(ms / 10))`.
export const gifDelay = ms => Math.max(1, Math.round(ms / 10));

// The colours that cover a large share of the frame, most common first. `counts` is an all-zero
// histogram over every 24-bit colour; it is left all-zero again for the next frame.
function flatColors(rgba, pixels, counts) {
  const key = i => (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2];
  for (let i = 0; i < rgba.length; i += 4) counts[key(i)]++;
  const min = Math.max(1, Math.ceil(pixels * FLAT_SHARE));
  const found = new Map();
  for (let i = 0; i < rgba.length; i += 4) { const k = key(i); if (counts[k] >= min) found.set(k, counts[k]); }
  for (let i = 0; i < rgba.length; i += 4) counts[key(i)] = 0;
  return [...found].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, MAX_FLAT)
    .map(([k]) => [(k >> 16) & 255, (k >> 8) & 255, k & 255]);
}

// One frame's palette: its exact flat colours, then gifenc's quantized colours for the rest.
export function framePalette(rgba, width, height, counts = new Uint32Array(1 << 24)) {
  const flat = flatColors(rgba, width * height, counts);
  const seen = new Set(flat.map(([r, g, b]) => (r << 16) | (g << 8) | b));
  const palette = flat.slice();
  if (seen.size < COLORS) {
    for (const [r, g, b] of quantize(rgba, COLORS - flat.length)) {
      const key = (r << 16) | (g << 8) | b;
      if (seen.has(key) || palette.length >= COLORS) continue;
      seen.add(key); palette.push([r, g, b]);
    }
  }
  return palette;
}

// Map an opaque RGBA frame onto `palette` with Floyd–Steinberg error diffusion; returns palette indices.
// `cache` (Int16Array of 2^24, reused across frames) memoizes the nearest entry per exact colour.
export function ditherFrame(rgba, width, height, palette, cache = new Int16Array(1 << 24)) {
  cache.fill(-1);
  const n = palette.length;
  const pr = new Int32Array(n), pg = new Int32Array(n), pb = new Int32Array(n);
  palette.forEach(([r, g, b], i) => { pr[i] = r; pg[i] = g; pb[i] = b; });
  // Search outward along green (the heaviest weight) and stop once green alone is farther than the best.
  const byG = Int32Array.from(palette.keys()).sort((a, b) => pg[a] - pg[b] || a - b);
  const startAt = new Int32Array(256);
  for (let v = 0, k = 0; v < 256; v++) { while (k < n && pg[byG[k]] < v) k++; startAt[v] = k; }
  const nearest = (r, g, b) => {
    const key = (r << 16) | (g << 8) | b;
    let best = cache[key];
    if (best >= 0) return best;
    let bestDist = Infinity;
    const visit = i => {
      const dr = r - pr[i], dg = g - pg[i], db = b - pb[i];
      const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (d < bestDist || (d === bestDist && i < best)) { bestDist = d; best = i; }
    };
    for (let up = startAt[g], down = up - 1; up < n || down >= 0;) {
      const gu = up < n ? pg[byG[up]] - g : Infinity, gd = down >= 0 ? g - pg[byG[down]] : Infinity;
      if (4 * Math.min(gu, gd) ** 2 > bestDist) break;
      if (gu <= gd) visit(byG[up++]); else visit(byG[down--]);
    }
    cache[key] = best;
    return best;
  };
  const index = new Uint8Array(width * height);
  // Error rows carry one pixel of padding on each side, three channels per pixel.
  let cur = new Float32Array((width + 2) * 3), next = new Float32Array((width + 2) * 3);
  const clamp = v => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4, e = (x + 1) * 3;
      const r = clamp(rgba[p] + cur[e]), g = clamp(rgba[p + 1] + cur[e + 1]), b = clamp(rgba[p + 2] + cur[e + 2]);
      const i = nearest(r, g, b);
      index[y * width + x] = i;
      const er = r - pr[i], eg = g - pg[i], eb = b - pb[i];
      if (er === 0 && eg === 0 && eb === 0) continue;
      cur[e + 3] += er * 7 / 16; cur[e + 4] += eg * 7 / 16; cur[e + 5] += eb * 7 / 16;
      next[e - 3] += er * 3 / 16; next[e - 2] += eg * 3 / 16; next[e - 1] += eb * 3 / 16;
      next[e] += er * 5 / 16; next[e + 1] += eg * 5 / 16; next[e + 2] += eb * 5 / 16;
      next[e + 3] += er / 16; next[e + 4] += eg / 16; next[e + 5] += eb / 16;
    }
    [cur, next] = [next, cur];
    next.fill(0);
  }
  return index;
}

// frames: [{ data: RGBA bytes, width, height, delay: ms }] → a GIF that loops forever, as a Buffer.
export function encodeGif(frames) {
  if (!frames.length) throw Error('encodeGif needs at least one frame');
  const gif = GIFEncoder();
  const cache = new Int16Array(1 << 24), counts = new Uint32Array(1 << 24);
  for (const f of frames) {
    const palette = framePalette(f.data, f.width, f.height, counts);
    const index = ditherFrame(f.data, f.width, f.height, palette, cache);
    gif.writeFrame(index, f.width, f.height, { palette, delay: gifDelay(f.delay) * 10, repeat: 0 });
  }
  gif.finish();
  return Buffer.from(gif.bytes());
}
