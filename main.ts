// png-squeeze-01-run-20261127: squeeze each 1280x720 RGBA screenshot into the
// smallest lossless PNG. Pure Node builtins, deterministic, one 60 s wall for 8.
// v1: form reduction (palette / grey / tRNS key, mirroring the kit's scale.mjs
// screen), per-row filter choice (fixed, minsum, pairs, brute-force by zlib),
// final stream by zlib level 9. A later revision swaps the final stream for an
// optimal-parse deflate written here. v4: hybrid final — the smaller of the
// optimal-parse stream and a zlib level-9 stream per instance.
import { inflateSync, deflateSync, constants } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const W = 1280;
const H = 720;

// ---------------------------------------------------------------- CRC-32
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(bytes, start, end) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
const ascii = (s) => Uint8Array.from(s, (ch) => ch.charCodeAt(0));
function pngOf(chunks) {
  let size = 8;
  for (const [, d] of chunks) size += 12 + d.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  let at = 8;
  for (const [type, data] of chunks) {
    view.setUint32(at, data.length);
    out.set(ascii(type), at + 4);
    out.set(data, at + 8);
    view.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    at += 12 + data.length;
  }
  return out;
}
function ihdrOf(width, height, colourType) {
  const d = new Uint8Array(13);
  const v = new DataView(d.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  d[8] = 8;
  d[9] = colourType;
  return d;
}

// ---------------------------------------------------------------- PNG decode
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = p > a ? p - a : a - p;
  const pb = p > b ? p - b : b - p;
  const pc = p > c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}
function decodePng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let header = null;
  let palette = null;
  let trns = null;
  const idat = [];
  while (at < bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      header = { width: view.getUint32(at - len - 4), height: 0, colourType: 0 };
      const dv = new DataView(data.buffer, data.byteOffset, 13);
      header = { width: dv.getUint32(0), height: dv.getUint32(4), colourType: data[9] };
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  const { width, height, colourType } = header;
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colourType];
  const stride = width * ch;
  const raw = inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat));
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    if (ft === 0) samples.set(raw.subarray(src, src + stride), o);
    else if (ft === 1) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (i >= ch ? samples[o + i - ch] : 0);
    else if (ft === 2) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (y > 0 ? samples[p + i] : 0);
    else if (ft === 3) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (((i >= ch ? samples[o + i - ch] : 0) + (y > 0 ? samples[p + i] : 0)) >> 1);
    else for (let i = 0; i < stride; i++) {
      const a = i >= ch ? samples[o + i - ch] : 0;
      const b = y > 0 ? samples[p + i] : 0;
      const c = y > 0 && i >= ch ? samples[p + i - ch] : 0;
      samples[o + i] = raw[src + i] + paeth(a, b, c);
    }
  }
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  if (colourType === 6) rgba.set(samples);
  else if (colourType === 2) {
    const key = trns === null ? -1 : (trns[1] << 16) | (trns[3] << 8) | trns[5];
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s]; rgba[d + 1] = samples[s + 1]; rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (colourType === 0) {
    const key = trns === null ? -1 : trns[1];
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = rgba[d + 1] = rgba[d + 2] = g;
      rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (colourType === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    const lut = new Uint8Array((palette.length / 3) * 4);
    for (let e = 0; e < palette.length / 3; e++) {
      lut[e * 4] = palette[e * 3]; lut[e * 4 + 1] = palette[e * 3 + 1]; lut[e * 4 + 2] = palette[e * 3 + 2];
      lut[e * 4 + 3] = trns !== null && e < trns.length ? trns[e] : 255;
    }
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i] * 4;
      rgba[d] = lut[e]; rgba[d + 1] = lut[e + 1]; rgba[d + 2] = lut[e + 2]; rgba[d + 3] = lut[e + 3];
    }
  }
  return { width, height, rgba };
}

// ---------------------------------------------------------------- analysis
function analyse(rgba) {
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  let opaque = true;
  let grey = true;
  const counts = new Map();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = u32[i];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  const colours = many ? null : [...counts.keys()].map((c) => {
    const b = new Uint8Array(Uint32Array.of(c).buffer);
    return { rgba: [b[0], b[1], b[2], b[3]], word: c, count: counts.get(c) };
  });
  return { opaque, grey, colours };
}
function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}
function samplesOf(rgba, ct) {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) { out[s] = rgba[d]; out[s + 1] = rgba[d + 3]; }
    else { out[s] = rgba[d]; out[s + 1] = rgba[d + 1]; out[s + 2] = rgba[d + 2]; }
  }
  return out;
}
function paletteForm(rgba, colours, order) {
  const lum = (c) => 299 * c.rgba[0] + 587 * c.rgba[1] + 114 * c.rgba[2];
  const entries = [...colours].sort((x, y) => {
    const ta = x.rgba[3] === 255 ? 1 : 0;
    const tb = y.rgba[3] === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.rgba[3] !== y.rgba[3]) return x.rgba[3] - y.rgba[3];
    if (order === 'luminance') return lum(x) - lum(y) || x.word - y.word;
    return y.count - x.count || x.word - y.word;
  });
  const index = new Map(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.rgba[0]; plte[i * 3 + 1] = c.rgba[1]; plte[i * 3 + 2] = c.rgba[2];
    if (c.rgba[3] !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.rgba[3]);
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  const indices = new Uint8Array(n);
  for (let i = 0; i < n; i++) indices[i] = index.get(u32[i]);
  return { plte, trns, indices };
}
function formsOf(rgba) {
  const { opaque, grey, colours } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    for (const order of ['count', 'luminance']) {
      const p = paletteForm(rgba, colours, order);
      forms.push({ colourType: 3, bpp: 1, samples: p.indices, plte: p.plte, trns: p.trns,
        filters: order === 'count' ? [0] : [0, 'minsum', 'brute'] });
    }
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct;
  let trns = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  forms.push({ colourType: ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns,
    filters: [0, 1, 2, 4, 'minsum', 'pairs', 'brute'] });
  return forms;
}

// ---------------------------------------------------------------- filtering
function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) out.set(cur);
  else if (type === 1) for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
  else if (type === 2) for (let i = 0; i < n; i++) out[i] = cur[i] - (prev === null ? 0 : prev[i]);
  else if (type === 3) for (let i = 0; i < n; i++) out[i] = cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev === null ? 0 : prev[i])) >> 1);
  else for (let i = 0; i < n; i++) {
    const a = i >= bpp ? cur[i - bpp] : 0;
    const b = prev === null ? 0 : prev[i];
    const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
    out[i] = cur[i] - paeth(a, b, c);
  }
}
function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}
const BRUTE_CONTEXT = 32768;
function pairsOf(row, seen, stamp) {
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (seen[pair] !== stamp) { seen[pair] = stamp; n++; }
  }
  return n;
}
function filtered(samples, width, height, bpp, choice) {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trial = Array.from({ length: 5 }, () => new Uint8Array(stride + 1));
  for (let t = 0; t < 5; t++) trial[t][0] = t;
  const seen = new Uint32Array(65536);
  let stamp = 0;
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRow(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    const before = raw.subarray(Math.max(0, at - BRUTE_CONTEXT), at);
    let type = 0;
    let best = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trial[t].subarray(1));
      let cost;
      if (choice === 'minsum') cost = signedSum(trial[t].subarray(1));
      else if (choice === 'pairs') cost = pairsOf(trial[t].subarray(1), seen, ++stamp);
      else cost = deflateSync(trial[t], before.length === 0 ? { level: 4, memLevel: 9 } : { level: 4, memLevel: 9, dictionary: before }).length;
      if (cost < best) { best = cost; type = t; }
    }
    raw.set(trial[type], at);
  }
  return raw;
}

// ---------------------------------------------------------------- screen
const SCREEN = { level: 6, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY };
const chunkBytes = (form) => (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);
function screen(rgba, width, height) {
  let best = null;
  for (const form of formsOf(rgba)) {
    const chunks = chunkBytes(form);
    for (const choice of form.filters) {
      const data = filtered(form.samples, width, height, form.bpp, choice);
      const zlib = deflateSync(data, SCREEN);
      const bytes = zlib.length + chunks;
      if (best === null || bytes < best.bytes) best = { form, data, bytes };
    }
  }
  // v4: also return the zlib level-9 stream of the screen winner. Level 9
  // beats the optimal parse on some rich/alpha instances (measured on
  // practice: i002 52,216 vs 54,001; i007 60,833 vs 66,400), so the main loop
  // keeps whichever stream is smaller (hybrid final). Level 9 costs ~0.1-0.5 s
  // per instance, ~2 s over the set.
  best.z9 = deflateSync(best.data, { level: 9, memLevel: 9 });
  return best;
}
function pngOfForm(width, height, form, idat) {
  const chunks = [['IHDR', ihdrOf(width, height, form.colourType)]];
  if (form.plte !== null) chunks.push(['PLTE', form.plte]);
  if (form.trns !== null) chunks.push(['tRNS', form.trns]);
  chunks.push(['IDAT', idat]);
  chunks.push(['IEND', new Uint8Array(0)]);
  return pngOf(chunks);
}

// ---------------------------------------------------------------- v3: optimal-parse deflate
// Zopfli-style pure-JS DEFLATE (hash-chain lazy matching + near/mid
// matches, optimal-parse DP, dynamic Huffman, fixed 512 KiB blocks).
// Replaces the final zlib level-9 encode; the screen still ranks
// forms/filters by zlib level 6. Deterministic: fixed counts, no
// clock/random/env. v3 adds the mid match (256 < dist <= 4096).

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

// length symbol (0..28) for a match length 3..258
const lenSymOf = new Uint8Array(259);
for (let s = 0; s < 29; s++) {
  const hi = LEN_BASE[s] + (LEN_EXTRA[s] ? (1 << LEN_EXTRA[s]) - 1 : 0);
  for (let l = LEN_BASE[s]; l <= hi && l <= 258; l++) lenSymOf[l] = s;
}
// distance symbol (0..29) for a distance 1..32768
const distSymOf = new Uint8Array(32769);
for (let s = 0; s < 30; s++) {
  const hi = DIST_BASE[s] + (DIST_EXTRA[s] ? (1 << DIST_EXTRA[s]) - 1 : 0);
  for (let d = DIST_BASE[s]; d <= hi && d <= 32768; d++) distSymOf[d] = s;
}
const FIXED_LIT_LEN = new Uint8Array(288);
for (let i = 0; i < 144; i++) FIXED_LIT_LEN[i] = 8;
for (let i = 144; i < 256; i++) FIXED_LIT_LEN[i] = 9;
for (let i = 256; i < 280; i++) FIXED_LIT_LEN[i] = 7;
for (let i = 280; i < 288; i++) FIXED_LIT_LEN[i] = 8;

// ---------------------------------------------------------------- Huffman
// Length-limited Huffman code lengths from frequencies.
// Build the true Huffman tree (heap, deterministic tie-breaks), then enforce
// maxLen by tree surgery: while a leaf is deeper than maxLen, take the
// deepest leaf x, let its sibling subtree take its parent's place, and split
// the shallowest leaf y into a new internal node holding y and x. Each step
// removes exactly one too-deep leaf and creates none (the shallowest leaf is
// always shallower than maxLen while the tree is complete and n < 2^maxLen),
// so it terminates with a valid prefix code of the required max length.
function buildLengths(freq, maxLen) {
  const n = freq.length;
  const lengths = new Uint8Array(n);
  let used = 0;
  let only = -1;
  for (let i = 0; i < n; i++) if (freq[i] > 0) { used++; only = i; }
  if (used === 0) return lengths;
  if (used === 1) { lengths[only] = 1; return lengths; }
  const maxNodes = 4 * used + 32;
  const nf = new Int32Array(maxNodes);
  const nd = new Int32Array(maxNodes);
  const parent = new Int32Array(maxNodes).fill(-1);
  const left = new Int32Array(maxNodes).fill(-1);
  const right = new Int32Array(maxNodes).fill(-1);
  const heap = new Int32Array(maxNodes);
  let heapSize = 0;
  const less = (a, b) => (nf[a] !== nf[b] ? nf[a] < nf[b] : nd[a] < nd[b]);
  const push = (x) => {
    heap[heapSize] = x;
    let i = heapSize++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!less(heap[i], heap[p])) break;
      const t = heap[i]; heap[i] = heap[p]; heap[p] = t; i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    heap[0] = heap[--heapSize];
    let i = 0;
    for (;;) {
      const l = i * 2 + 1, r = l + 1;
      let m = i;
      if (l < heapSize && less(heap[l], heap[m])) m = l;
      if (r < heapSize && less(heap[r], heap[m])) m = r;
      if (m === i) break;
      const t = heap[i]; heap[i] = heap[m]; heap[m] = t; i = m;
    }
    return top;
  };
  const leafOf = new Int32Array(n).fill(-1);
  let nodeCount = 0;
  for (let i = 0; i < n; i++) if (freq[i] > 0) {
    leafOf[i] = nodeCount;
    nf[nodeCount] = freq[i];
    nd[nodeCount] = 0;
    push(nodeCount);
    nodeCount++;
  }
  while (heapSize >= 2) {
    const a = pop(), b = pop();
    left[nodeCount] = a;
    right[nodeCount] = b;
    nf[nodeCount] = nf[a] + nf[b];
    nd[nodeCount] = Math.max(nd[a], nd[b]) + 1;
    parent[a] = nodeCount;
    parent[b] = nodeCount;
    push(nodeCount);
    nodeCount++;
  }
  let root = pop();
  const depth = new Int32Array(maxNodes);
  const computeDepths = () => {
    // Walk down from the root (surgery nodes can have a smaller-index parent,
    // so parent-pointer order does not work).
    depth.fill(0);
    const stack = [root];
    while (stack.length > 0) {
      const u = stack.pop();
      const l = left[u], r = right[u];
      if (l >= 0) { depth[l] = depth[u] + 1; stack.push(l); }
      if (r >= 0) { depth[r] = depth[u] + 1; stack.push(r); }
    }
  };
  computeDepths();
  // Safety valve: a length limit below ceil(log2(used)) is infeasible (a
  // binary tree of depth maxLen holds at most 2^maxLen leaves); our
  // alphabets never hit that (litlen 286 < 2^15, cl 19 < 2^7), but never loop
  // forever if one did.
  let guard = 0;
  for (;;) {
    let x = -1, y = -1, xd = -1, yd = 1 << 30;
    for (let i = 0; i < n; i++) if (freq[i] > 0) {
      const d = depth[leafOf[i]];
      if (d > xd) { xd = d; x = leafOf[i]; }
      if (d < yd) { yd = d; y = leafOf[i]; }
    }
    if (xd <= maxLen) break;
    if (++guard > 2 * used) break;
    const P = parent[x];
    const S = left[P] === x ? right[P] : left[P];
    const G = parent[P];
    parent[S] = G;
    if (G >= 0) { if (left[G] === P) left[G] = S; else right[G] = S; }
    else root = S;
    parent[P] = -2;
    const M = nodeCount++;
    parent[M] = parent[y];
    if (parent[y] >= 0) { if (left[parent[y]] === y) left[parent[y]] = M; else right[parent[y]] = M; }
    else root = M;
    left[M] = y;
    right[M] = x;
    parent[y] = M;
    parent[x] = M;
    computeDepths();
  }
  for (let i = 0; i < n; i++) if (freq[i] > 0) lengths[i] = depth[leafOf[i]];
  return lengths;
}

function revBits(v, len) {
  let r = 0;
  for (let i = 0; i < len; i++) r = (r << 1) | ((v >> i) & 1);
  return r;
}

function canonicalCodes(lengths) {
  let maxLen = 0;
  for (const l of lengths) if (l > maxLen) maxLen = l;
  const blCount = new Uint16Array(maxLen + 1);
  for (const l of lengths) if (l) blCount[l]++;
  const nextCode = new Uint16Array(maxLen + 1);
  let code = 0;
  for (let b = 1; b <= maxLen; b++) { code = (code + blCount[b - 1]) << 1; nextCode[b] = code; }
  // DEFLATE packs Huffman codes most-significant-bit first, so store each
  // code bit-reversed for the LSB-first bit writer.
  const codes = new Uint16Array(lengths.length);
  for (let i = 0; i < lengths.length; i++) if (lengths[i]) codes[i] = revBits(nextCode[lengths[i]]++, lengths[i]);
  return codes;
}

// ---------------------------------------------------------------- bit writer
class BitWriter {
  constructor(cap) {
    this.buf = new Uint8Array(cap);
    this.pos = 0;
    this.bitbuf = 0;
    this.bitcnt = 0;
  }
  grow(need) {
    if (this.pos + need + 8 > this.buf.length) {
      const nb = new Uint8Array(Math.max(this.buf.length * 2, this.pos + need + 1024));
      nb.set(this.buf.subarray(0, this.pos));
      this.buf = nb;
    }
  }
  put(val, len) {
    this.bitbuf |= val << this.bitcnt;
    this.bitcnt += len;
    while (this.bitcnt >= 8) {
      this.grow(1);
      this.buf[this.pos++] = this.bitbuf & 255;
      this.bitbuf >>>= 8;
      this.bitcnt -= 8;
    }
  }
  align() {
    if (this.bitcnt > 0) {
      this.grow(1);
      this.buf[this.pos++] = this.bitbuf & 255;
      this.bitbuf = 0;
      this.bitcnt = 0;
    }
  }
  bytes() { return this.buf.subarray(0, this.pos); }
}

// ---------------------------------------------------------------- match search
const HASH_SIZE = 32768;
const HASH_MASK = 32767;
function hash3(d, i) {
  return (Math.imul(((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]), 2654435761) >>> 17) & HASH_MASK;
}

// Longest match at every position of data[start..end): lenArr/distArr (block
// relative). Chains persist across the whole data so matches may reach into
// earlier blocks; the DP caps match length at its block end. `stride` (the
// PNG row length, filter byte included) names the distance the previous row
// sits at: for filtered screenshots the same column of the row above is by
// far the most valuable match, but for common 3-byte patterns it sits behind
// thousands of same-row candidates in the hash chain, so it is tested
// explicitly before the chain walk. `runLen[i]` is the length (capped at 258)
// of the run of data[i] starting at i, so the distance-1 match at i is known
// exactly in O(1): among equal-length matches the smallest distance wins,
// because its distance code is cheapest. A second, near match (lenNear/
// distNear, dist <= 256) is tracked alongside the longest: in textured
// regions the longest match is often a far stride match whose distance code
// costs ~12 extra bits, while a slightly shorter near match is cheaper per
// byte; the DP needs to see both to choose. Near candidates are extended
// fully (the chain walk visits nearest first), far ones only when they can
// beat the current best. The walk runs when the best is weak, or far (so a
// near alternative is worth looking for), or not yet maximal.
function findMatches(data, start, end, lenArr, distArr, maxChain, searchThresh, stride, runLen, lenNear, distNear, lenMid, distMid, lenClose, distClose) {
  const head = new Int32Array(HASH_SIZE).fill(-1);
  const prev = new Int32Array(end - start);
  const NEAR = 256;
  const MID = 4096;
  let prevLen = 0, prevDist = 0;
  for (let i = start; i < end; i++) {
    const rel = i - start;
    const remaining = end - i;
    let best = 0, bestDist = 0;
    let nbest = 0, nbestDist = 0;
    let mbest = 0, mbestDist = 0;
    // v4 sublen: the smallest distance achieving length >= 3 in the near
    // band. The chain walk visits candidates nearest first, so the first
    // near candidate with len >= 3 is that minimum; the DP can then emit a
    // short match at the cheap distance instead of truncating the longer
    // near match at its farther distance.
    let cbest = 0, cbestDist = 0;
    if (remaining >= 3) {
      const h = hash3(data, i);
      const maxL = remaining < 258 ? remaining : 258;
      if (prevLen > 1) {
        let len = prevLen - 1;
        const d0 = prevDist;
        while (len < maxL && data[i + len] === data[i - d0 + len]) len++;
        if (len >= 3) {
          best = len; bestDist = d0;
          if (d0 <= NEAR && len > nbest) { nbest = len; nbestDist = d0; }
          else if (d0 <= MID && len > mbest) { mbest = len; mbestDist = d0; }
        }
      }
      // Distance-1 run match, exact from runLen: among equal lengths the
      // smallest distance wins (cheapest distance code).
      if (i > start && runLen[i] >= 3 && data[i] === data[i - 1]) {
        const L1 = runLen[i] < maxL ? runLen[i] : maxL;
        if (L1 > best || (L1 === best && bestDist > 1)) { best = L1; bestDist = 1; }
        if (L1 > nbest) { nbest = L1; nbestDist = 1; }
        if (L1 >= 3) { cbest = L1; cbestDist = 1; }
      }
      if ((best < searchThresh || (bestDist > NEAR && nbest < searchThresh)) && best < 258) {
        // The previous row, at distance `stride`: tested first, it is the
        // match the chain walk would take thousands of steps to reach.
        if (stride > 0 && i >= start + stride) {
          const cs = i - stride;
          if (best < maxL && data[cs + best] === data[i + best]) {
            let len = 0;
            while (len < maxL && data[cs + len] === data[i + len]) len++;
            if (len > best) { best = len; bestDist = stride; }
          }
        }
        let cur = head[h];
        let chain = 0;
        const limit = i - 32768;
        while (cur >= 0 && cur >= limit && chain++ < maxChain) {
          const d = i - cur;
          if (d <= MID) {
            // Near/mid candidate: extend fully, it may be the cheap
            // alternative to a far longest match.
            let len = 0;
            while (len < maxL && data[cur + len] === data[i + len]) len++;
            if (len >= 3) {
              if (d <= NEAR) {
                if (len > nbest) { nbest = len; nbestDist = d; }
                if (cbestDist === 0) { cbest = len; cbestDist = d; }
              }
              else if (len > mbest) { mbest = len; mbestDist = d; }
              if (len > best) {
                best = len; bestDist = d;
                if (len >= 258) break;
              }
            }
          } else if (best < maxL && data[cur + best] === data[i + best]) {
            let len = 0;
            while (len < maxL && data[cur + len] === data[i + len]) len++;
            if (len > best) {
              best = len; bestDist = d;
              if (len >= 258) break;
            }
          }
          cur = prev[cur - start];
        }
      }
      prev[rel] = head[h];
      head[h] = i;
    }
    lenArr[rel] = best;
    distArr[rel] = bestDist;
    if (lenNear) { lenNear[rel] = nbest; distNear[rel] = nbestDist; }
    if (lenMid) { lenMid[rel] = mbest; distMid[rel] = mbestDist; }
    if (lenClose) { lenClose[rel] = cbest; distClose[rel] = cbestDist; }
    prevLen = best;
    prevDist = bestDist;
  }
}

// ---------------------------------------------------------------- LZ77 passes
// Lazy parse: only frequencies (for the first Huffman build).
function lazyFreq(data, start, end, lenArr, distArr, litFreq, distFreq) {
  let i = start;
  while (i < end) {
    const len = lenArr[i];
    if (len >= 3) {
      const nextLen = i + 1 < end ? lenArr[i + 1] : 0;
      if (nextLen > len) { litFreq[data[i]]++; i++; continue; }
      litFreq[257 + lenSymOf[len]]++;
      distFreq[distSymOf[distArr[i]]]++;
      i += len;
    } else {
      litFreq[data[i]]++;
      i++;
    }
  }
  litFreq[256]++;
}

// Optimal-parse DP over one block. Returns tokens as three parallel arrays:
// syms (literal byte 0..255, or 257+lenSym), mlens (match length, 0 literal),
// dists (distance, 0 literal). Considers the longest match, the near match
// (lenNear/distNear), the mid match (lenMid/distMid) and the close match
// (lenClose/distClose: smallest near-band distance with length >= 3) at each
// position; decDist records which distance the winning transition used.
function dpParse(data, start, end, lenArr, distArr, litLen, distLen, lenNear, distNear, lenMid, distMid, lenClose, distClose) {
  const n = end - start;
  const INF = 1000000000;
  const cost = new Int32Array(n + 1);
  const dec = new Int16Array(n + 1);
  const decDist = new Int32Array(n + 1);
  for (let i = 1; i <= n; i++) cost[i] = INF;
  const lenCost = new Int32Array(29);
  for (let s = 0; s < 29; s++) lenCost[s] = litLen[257 + s] + LEN_EXTRA[s];
  for (let i = 0; i < n; i++) {
    const c = cost[i];
    const lc = c + litLen[data[start + i]];
    if (lc < cost[i + 1]) { cost[i + 1] = lc; dec[i + 1] = 0; decDist[i + 1] = 0; }
    for (let m = 0; m < 4; m++) {
      const ml0 = m === 0 ? lenArr[start + i] : (m === 1 ? (lenNear ? lenNear[start + i] : 0) : (m === 2 ? (lenMid ? lenMid[start + i] : 0) : (lenClose ? lenClose[start + i] : 0)));
      if (ml0 < 3) continue;
      const d = m === 0 ? distArr[start + i] : (m === 1 ? distNear[start + i] : (m === 2 ? distMid[start + i] : distClose[start + i]));
      if (m === 1 && ml0 === lenArr[start + i] && d === distArr[start + i]) continue;
      if (m === 2 && ml0 === lenArr[start + i] && d === distArr[start + i]) continue;
      if (m === 2 && lenNear && ml0 === lenNear[start + i] && d === distNear[start + i]) continue;
      if (m === 3 && ml0 === lenArr[start + i] && d === distArr[start + i]) continue;
      if (m === 3 && lenNear && ml0 === lenNear[start + i] && d === distNear[start + i]) continue;
      if (m === 3 && lenMid && ml0 === lenMid[start + i] && d === distMid[start + i]) continue;
      const ml = ml0 > n - i ? n - i : ml0;
      const ds = distSymOf[d];
      const dc = distLen[ds] + DIST_EXTRA[ds];
      for (let s = 0; s < 29; s++) {
        const base = LEN_BASE[s];
        if (base > ml) break;
        const maxInSym = base + (LEN_EXTRA[s] ? (1 << LEN_EXTRA[s]) - 1 : 0);
        const L = ml < maxInSym ? ml : maxInSym;
        const mc = c + lenCost[s] + dc;
        if (mc < cost[i + L]) { cost[i + L] = mc; dec[i + L] = L; decDist[i + L] = d; }
      }
    }
  }
  const syms = [];
  const mlens = [];
  const dists = [];
  let i = n;
  while (i > 0) {
    const L = dec[i];
    if (L === 0) {
      syms.push(data[start + i - 1]);
      mlens.push(0);
      dists.push(0);
      i--;
    } else {
      const st = i - L;
      syms.push(257 + lenSymOf[L]);
      mlens.push(L);
      dists.push(decDist[i]);
      i = st;
    }
  }
  syms.reverse(); mlens.reverse(); dists.reverse();
  return { syms, mlens, dists };
}

// Seed frequencies so the Huffman code covers every symbol the optimal parse
// might emit. The lazy/token passes only count the symbols they used, but the
// DP can emit a literal the passes never emitted (a byte the block holds) or
// a length/distance symbol they never used; a symbol with no count gets
// length 0, which the DP would read as free. Seeding a count of 1 prices it
// as the rare symbol it is.
function seedFreq(data, start, end, litFreq, distFreq) {
  for (let i = start; i < end; i++) if (litFreq[data[i]] === 0) litFreq[data[i]] = 1;
  for (let s = 257; s <= 285; s++) if (litFreq[s] === 0) litFreq[s] = 1;
  for (let s = 0; s < 30; s++) if (distFreq[s] === 0) distFreq[s] = 1;
  if (litFreq[256] === 0) litFreq[256] = 1;
}

function tokenFreq(toks, litFreq, distFreq) {
  const { syms, mlens, dists } = toks;
  for (let k = 0; k < syms.length; k++) {
    litFreq[syms[k]]++;
    if (mlens[k] > 0) distFreq[distSymOf[dists[k]]]++;
  }
  litFreq[256]++;
}

// ---------------------------------------------------------------- block emit
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function rleCodeLens(lens, count) {
  const out = [];
  let i = 0;
  while (i < count) {
    const v = lens[i];
    let run = 1;
    while (i + run < count && lens[i + run] === v) run++;
    if (v === 0) {
      let r = run;
      while (r >= 11) { const take = r > 138 ? 138 : r; out.push([18, take - 11, 7]); r -= take; }
      if (r >= 3) { out.push([17, r - 3, 3]); r = 0; }
      while (r > 0) { out.push([0, 0, 0]); r--; }
    } else {
      out.push([v, 0, 0]);
      let r = run - 1;
      while (r >= 3) { const take = r > 6 ? 6 : r; out.push([16, take - 3, 2]); r -= take; }
      while (r > 0) { out.push([v, 0, 0]); r--; }
    }
    i += run;
  }
  return out;
}

function dynamicHeader(litLen, distLen) {
  let maxLit = 256;
  for (let i = 286; i >= 0; i--) if (litLen[i]) { maxLit = i; break; }
  let maxDist = 0;
  for (let i = 29; i >= 0; i--) if (distLen[i]) { maxDist = i; break; }
  const hlit = maxLit + 1;
  const hdist = maxDist + 1;
  const allLens = new Uint8Array(hlit + hdist);
  allLens.set(litLen.subarray(0, hlit), 0);
  allLens.set(distLen.subarray(0, hdist), hlit);
  const rle = rleCodeLens(allLens, hlit + hdist);
  const clFreq = new Uint32Array(19);
  for (const [s] of rle) clFreq[s]++;
  const clLen = buildLengths(clFreq, 7);
  const clCode = canonicalCodes(clLen);
  let hclen = 19;
  while (hclen > 4 && clLen[CL_ORDER[hclen - 1]] === 0) hclen--;
  let bits = 3 + 5 + 5 + 4 + hclen * 3;
  for (const [s, , eb] of rle) bits += clLen[s] + eb;
  return { hlit, hdist, hclen, clLen, clCode, rle, bits };
}

function emitDynamic(bw, bfinal, toks, litLen, distLen, hdr) {
  const litCode = canonicalCodes(litLen);
  const distCode = canonicalCodes(distLen);
  bw.put(bfinal, 1);
  bw.put(2, 2);
  bw.put(hdr.hlit - 257, 5);
  bw.put(hdr.hdist - 1, 5);
  bw.put(hdr.hclen - 4, 4);
  for (let k = 0; k < hdr.hclen; k++) bw.put(hdr.clLen[CL_ORDER[k]], 3);
  for (const [s, extra, bits] of hdr.rle) {
    bw.put(hdr.clCode[s], hdr.clLen[s]);
    if (bits) bw.put(extra, bits);
  }
  const { syms, mlens, dists } = toks;
  for (let k = 0; k < syms.length; k++) {
    const s = syms[k];
    bw.put(litCode[s], litLen[s]);
    if (mlens[k] > 0) {
      const ls = s - 257;
      bw.put(mlens[k] - LEN_BASE[ls], LEN_EXTRA[ls]);
      const ds = distSymOf[dists[k]];
      bw.put(distCode[ds], distLen[ds]);
      bw.put(dists[k] - DIST_BASE[ds], DIST_EXTRA[ds]);
    }
  }
  bw.put(litCode[256], litLen[256]);
}

function emitFixed(bw, bfinal, toks) {
  bw.put(bfinal, 1);
  bw.put(1, 2);
  const { syms, mlens, dists } = toks;
  for (let k = 0; k < syms.length; k++) {
    const s = syms[k];
    bw.put(fixedCode(s), FIXED_LIT_LEN[s]);
    if (mlens[k] > 0) {
      const ls = s - 257;
      bw.put(mlens[k] - LEN_BASE[ls], LEN_EXTRA[ls]);
      const ds = distSymOf[dists[k]];
      bw.put(revBits(ds, 5), 5);
      bw.put(dists[k] - DIST_BASE[ds], DIST_EXTRA[ds]);
    }
  }
  bw.put(fixedCode(256), 7);
}
function fixedCode(s) {
  const len = FIXED_LIT_LEN[s];
  let code;
  if (s < 144) code = 0x30 + s;
  else if (s < 256) code = 0x190 + (s - 144);
  else if (s < 280) code = s - 256;
  else code = 0xc0 + (s - 280);
  return revBits(code, len);
}

// Token cost under a code-length table (for the fixed-vs-dynamic choice).
function tokenBits(toks, litLen, distLen) {
  const { syms, mlens, dists } = toks;
  let bits = 0;
  for (let k = 0; k < syms.length; k++) {
    bits += litLen[syms[k]];
    if (mlens[k] > 0) {
      const ls = syms[k] - 257;
      bits += LEN_EXTRA[ls];
      const ds = distSymOf[dists[k]];
      bits += distLen[ds] + DIST_EXTRA[ds];
    }
  }
  return bits;
}

// ---------------------------------------------------------------- adler32
function adler32(bytes) {
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length;) {
    const end = Math.min(bytes.length, i + 5552);
    for (; i < end; i++) { a += bytes[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// ---------------------------------------------------------------- main entry
function deflateOptimal(data, opts = {}) {
  const blockSize = opts.blockSize ?? 524288;
  const maxChain = opts.maxChain ?? 64;
  const searchThresh = opts.searchThresh ?? 32;
  const stride = opts.stride ?? 0;
  const dpIters = opts.dpIters ?? 2;
  const n = data.length;
  const lenArr = new Uint16Array(n);
  const distArr = new Int32Array(n);
  const lenNear = new Uint16Array(n);
  const distNear = new Int32Array(n);
  const lenMid = new Uint16Array(n);
  const distMid = new Int32Array(n);
  const lenClose = new Uint16Array(n);
  const distClose = new Int32Array(n);
  // Run lengths (capped at 258) for the distance-1 match check.
  const runLen = new Uint16Array(n);
  for (let i = n - 1; i >= 0; i--) runLen[i] = i + 1 < n && data[i] === data[i + 1] ? Math.min(runLen[i + 1] + 1, 258) : 1;
  findMatches(data, 0, n, lenArr, distArr, maxChain, searchThresh, stride, runLen, lenNear, distNear, lenMid, distMid, lenClose, distClose);
  const bw = new BitWriter(n + (n >> 2) + 65536);
  bw.put(0x78, 8);
  bw.put(0x9c, 8);
  const blocks = Math.max(1, Math.ceil(n / blockSize));
  for (let b = 0; b < blocks; b++) {
    const start = b * blockSize;
    const end = Math.min(n, start + blockSize);
    const bfinal = b === blocks - 1 ? 1 : 0;
    const litFreq = new Uint32Array(286);
    const distFreq = new Uint32Array(30);
    lazyFreq(data, start, end, lenArr, distArr, litFreq, distFreq);
    seedFreq(data, start, end, litFreq, distFreq);
    let litLen = buildLengths(litFreq, 15);
    let distLen = buildLengths(distFreq, 15);
    let toks = null;
    for (let it = 0; it < dpIters; it++) {
      toks = dpParse(data, start, end, lenArr, distArr, litLen, distLen, lenNear, distNear, lenMid, distMid, lenClose, distClose);
      litFreq.fill(0);
      distFreq.fill(0);
      tokenFreq(toks, litFreq, distFreq);
      seedFreq(data, start, end, litFreq, distFreq);
      litLen = buildLengths(litFreq, 15);
      distLen = buildLengths(distFreq, 15);
    }
    // fixed vs dynamic: compare exact totals (tokens + EOB + header)
    const dynBits = tokenBits(toks, litLen, distLen) + litLen[256];
    const fixBits = tokenBits(toks, FIXED_LIT_LEN, new Uint8Array(30).fill(5)) + 7;
    let distUsed = 0;
    for (let i = 0; i < 30; i++) if (distLen[i]) distUsed++;
    const hdr = dynamicHeader(litLen, distLen);
    const useFixed = distUsed === 0 || fixBits + 3 <= dynBits + hdr.bits;
    if (useFixed) emitFixed(bw, bfinal, toks);
    else emitDynamic(bw, bfinal, toks, litLen, distLen, hdr);
  }
  bw.align();
  const out = bw.bytes();
  const res = new Uint8Array(out.length + 4);
  res.set(out, 0);
  new DataView(res.buffer).setUint32(out.length, adler32(data));
  return res;
}

// ---------------------------------------------------------------- main
for (const id of readdirSync(I).sort()) {
  const image = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  const { form, data, z9 } = screen(image.rgba, image.width, image.height);
  // v2: optimal-parse DEFLATE instead of zlib level 9. Stride is the PNG
  // row length (filter byte included) for the previous-row match.
  const opt = deflateOptimal(data, { stride: image.width * form.bpp + 1, maxChain: 64, searchThresh: 32, dpIters: 3 });
  // v4 hybrid: keep the smaller of the optimal-parse stream and the level-9
  // stream (level 9 wins on i002/i007, the optimal parse everywhere else).
  const zlib = opt.length <= z9.length ? opt : new Uint8Array(z9);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), pngOfForm(image.width, image.height, form, new Uint8Array(zlib)));
}
