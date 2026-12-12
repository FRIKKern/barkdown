// The status GIF is encoded in Node (tests/lib/gif-encode.mjs), with no ImageMagick on the host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeGif, ditherFrame, framePalette, gifDelay } from './lib/gif-encode.mjs';

const frame = (width, height, paint, delay) => {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [r, g, b] = paint(x, y); const p = (y * width + x) * 4;
    data[p] = r; data[p + 1] = g; data[p + 2] = b; data[p + 3] = 255;
  }
  return { data, width, height, delay };
};

// Walk the GIF's blocks: the screen size, the loop count, and each frame's delay and size.
function readGif(buf) {
  const u16 = o => buf[o] | (buf[o + 1] << 8);
  const header = buf.subarray(0, 6).toString('latin1');
  const out = { header, width: u16(6), height: u16(8), loop: null, frames: [] };
  let o = 13; if (buf[10] & 0x80) o += 3 * (1 << ((buf[10] & 7) + 1));
  const skipSubBlocks = () => { while (buf[o] !== 0) o += buf[o] + 1; o++; };
  let delay = null;
  for (;;) {
    const kind = buf[o++];
    if (kind === 0x3b) break;
    if (kind === 0x21) {
      const label = buf[o++];
      if (label === 0xf9) { delay = u16(o + 2); o += buf[o] + 1; skipSubBlocks(); continue; }
      if (label === 0xff && buf.subarray(o + 1, o + 12).toString('latin1') === 'NETSCAPE2.0') out.loop = u16(o + 12 + 2);
      skipSubBlocks(); continue;
    }
    assert.equal(kind, 0x2c, `unexpected block 0x${kind?.toString(16)} at ${o - 1}`);
    const w = u16(o + 4), h = u16(o + 6), flags = buf[o + 8]; o += 9;
    if (flags & 0x80) o += 3 * (1 << ((flags & 7) + 1));
    o++; skipSubBlocks();
    out.frames.push({ width: w, height: h, delay });
    delay = null;
  }
  return out;
}

test('encodes a looping GIF with every frame, in order, at its delay', () => {
  const w = 6, h = 4;
  const frames = [
    frame(w, h, () => [255, 255, 255], 120),
    frame(w, h, x => [x * 40, 30, 200 - x * 30], 333),
    frame(w, h, (x, y) => ((x + y) % 2 ? [20, 20, 24] : [250, 120, 0]), 2000),
  ];
  const gif = readGif(encodeGif(frames));
  assert.equal(gif.header, 'GIF89a');
  assert.deepEqual([gif.width, gif.height], [w, h]);
  assert.equal(gif.loop, 0, 'loops forever, like -loop 0');
  assert.equal(gif.frames.length, 3);
  assert.deepEqual(gif.frames.map(f => f.delay), [12, 33, 200]);
  assert.ok(gif.frames.every(f => f.width === w && f.height === h));
});

test('delays round to centiseconds and never reach zero', () => {
  assert.equal(gifDelay(120), 12);
  assert.equal(gifDelay(2000), 200);
  assert.equal(gifDelay(4), 1);
  const gif = readGif(encodeGif([frame(2, 2, () => [0, 0, 0], 4), frame(2, 2, () => [9, 9, 9], 125)]));
  assert.deepEqual(gif.frames.map(f => f.delay), [1, 13]);
});

test('flat UI colours stay exact; a gradient between two palette colours is dithered, not banded', () => {
  const flat = frame(8, 8, () => [31, 33, 38], 120);
  const flatPalette = framePalette(flat.data, 8, 8);
  assert.deepEqual(flatPalette[0], [31, 33, 38]);
  assert.ok(ditherFrame(flat.data, 8, 8, flatPalette).every(i => i === 0), 'a flat surface gets no dither noise');

  // A mid-grey between black and white must mix both entries, about half and half.
  const grey = frame(16, 16, () => [128, 128, 128], 120);
  const index = ditherFrame(grey.data, 16, 16, [[0, 0, 0], [255, 255, 255]]);
  const white = index.reduce((n, i) => n + i, 0);
  assert.ok(white > 96 && white < 160, `expected a ~50% mix, got ${white}/256 white`);
});

test('the pruned nearest-colour search agrees with a full scan', () => {
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 8) & 255;
  const palette = Array.from({ length: 200 }, () => [rnd(), rnd(), rnd()]);
  const cache = new Int16Array(1 << 24);
  for (let k = 0; k < 64; k++) {
    const c = [rnd(), rnd(), rnd()];
    let best = 0, bestDist = Infinity;
    palette.forEach(([r, g, b], i) => { const d = 2 * (c[0] - r) ** 2 + 4 * (c[1] - g) ** 2 + 3 * (c[2] - b) ** 2; if (d < bestDist) { bestDist = d; best = i; } });
    // A 1×1 frame has no neighbours to diffuse into, so its index is the plain nearest entry.
    assert.equal(ditherFrame(frame(1, 1, () => c, 0).data, 1, 1, palette, cache)[0], best, `colour ${c}`);
  }
});

test('refuses an empty capture', () => {
  assert.throws(() => encodeGif([]), /at least one frame/);
});
