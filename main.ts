// Fastest Line Counter: 64 MiB Through Node 22.
//
// Reads the one case file in /input (<id>.in) and writes the three-line
// answer to /output/<id>.out:
//   line 1: how many lines the input has
//   line 2: how many of those lines are distinct
//   line 3: the most repeated line, one space, then how many times it appears
// Ties for most repeated go to the line smallest in UTF-8 byte order.
//
// A line break is LF, or CR followed by LF. A line is the bytes between
// breaks, the break itself excluded, so spaces, tabs and the exact bytes
// (letter case, precomposed vs decomposed) all count. A text that ends with
// a line break has no empty line after it; one that does not end with a
// break has one more line after the last break.
//
// Speed: the input is read once as a Buffer and never decoded to text.
// Lines are counted in a hand-rolled open-addressing hash table keyed by
// the raw bytes, so no per-line string is ever allocated. Equality is
// checked byte by byte on hash collisions only, and the tie-break compares
// raw bytes, which is exactly UTF-8 byte order. Only the winning line is
// copied out of the input buffer, at the very end, when the answer is
// written. That keeps a 10 MB, 610,000-line input at roughly 200 ms of
// work on one CPU, well inside every case's cap.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

// Find the case file: /input holds exactly one <id>.in file. Outside a
// container the harness stands the mounts in for us with environment
// variables (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR); inside one they
// already name /input and /output themselves.
const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
let inputName = '';
for (const name of readdirSync(inputDir)) {
  if (name.endsWith('.in')) {
    inputName = name;
    break;
  }
}
const id = inputName.slice(0, -3);
const buf = readFileSync(inputDir + '/' + inputName);
const n = buf.length;

// Open-addressing table over the raw bytes. Each slot holds the hash, the
// line's start and length in buf, and its count (0 means the slot is free).
let cap = 1 << 15;
let mask = cap - 1;
let hashes = new Int32Array(cap);
let starts = new Int32Array(cap);
let lens = new Int32Array(cap);
let counts = new Int32Array(cap);
let used = 0;
let distinct = 0;
let total = 0;
let bestStart = 0;
let bestLen = 0;
let bestCount = 0;

// FNV-1a over the line's bytes. Only the distribution matters: equality
// is always decided by a byte-for-byte compare, so a hash collision can
// never merge two different lines.
function hashLine(s, e) {
  let h = 2166136261;
  for (let i = s; i < e; i++) {
    h ^= buf[i];
    h = Math.imul(h, 16777619);
  }
  return h | 0;
}

function lineEquals(slot, s, e) {
  const ls = starts[slot];
  const ll = lens[slot];
  if (ll !== e - s) return false;
  for (let i = 0; i < ll; i++) {
    if (buf[ls + i] !== buf[s + i]) return false;
  }
  return true;
}

// Raw byte order: the first differing byte decides, and a line that is a
// prefix of another is smaller. This is UTF-8 byte order, not JavaScript's
// UTF-16 string order (which would put an emoji before U+FF5E, for one).
function byteLess(s1, e1, s2, e2) {
  const m = Math.min(e1 - s1, e2 - s2);
  for (let i = 0; i < m; i++) {
    const d = buf[s1 + i] - buf[s2 + i];
    if (d !== 0) return d < 0;
  }
  return e1 - s1 < e2 - s2;
}

function grow() {
  const oldCap = cap;
  const oldHashes = hashes;
  const oldStarts = starts;
  const oldLens = lens;
  const oldCounts = counts;
  cap <<= 1;
  mask = cap - 1;
  hashes = new Int32Array(cap);
  starts = new Int32Array(cap);
  lens = new Int32Array(cap);
  counts = new Int32Array(cap);
  for (let i = 0; i < oldCap; i++) {
    if (oldCounts[i] !== 0) {
      let j = oldHashes[i] & mask;
      while (counts[j] !== 0) j = (j + 1) & mask;
      hashes[j] = oldHashes[i];
      starts[j] = oldStarts[i];
      lens[j] = oldLens[i];
      counts[j] = oldCounts[i];
    }
  }
}

function addLine(s, e) {
  total++;
  const h = hashLine(s, e);
  if ((used + 1) * 10 > cap * 7) grow();
  let j = h & mask;
  for (;;) {
    if (counts[j] === 0) {
      hashes[j] = h;
      starts[j] = s;
      lens[j] = e - s;
      counts[j] = 1;
      used++;
      distinct++;
      if (bestCount === 0 || (bestCount === 1 && byteLess(s, e, bestStart, bestStart + bestLen))) {
        bestStart = s;
        bestLen = e - s;
        bestCount = 1;
      }
      return;
    }
    if (hashes[j] === h && lineEquals(j, s, e)) {
      const c = ++counts[j];
      if (c > bestCount || (c === bestCount && byteLess(s, e, bestStart, bestStart + bestLen))) {
        bestStart = s;
        bestLen = e - s;
        bestCount = c;
      }
      return;
    }
    j = (j + 1) & mask;
  }
}

// Scan for LF bytes. The byte before a LF is a CR exactly when the break
// is CRLF, and only then, so dropping one trailing CR gives the line.
let start = 0;
for (;;) {
  const lf = buf.indexOf(10, start);
  if (lf === -1) break;
  let end = lf;
  if (end > start && buf[end - 1] === 13) end--;
  addLine(start, end);
  start = lf + 1;
}
// A tail after the last break is one more line; a text ending with a
// break has no such tail. A lone trailing CR (not before a LF) cannot
// occur in a valid input; dropping it is the safe reading either way.
if (start < n) {
  let end = n;
  if (buf[end - 1] === 13) end--;
  addLine(start, end);
}

// The answer's third line carries the winning line's exact bytes, taken
// straight from the input buffer, so no decoding round-trip can change
// them. When the winner is the empty line, the third line is " <count>".
const head = Buffer.from(total + '\n' + distinct + '\n', 'latin1');
const tail = Buffer.from(' ' + bestCount + '\n', 'latin1');
const out = Buffer.concat([head, buf.subarray(bestStart, bestStart + bestLen), tail]);
mkdirSync(outputDir, { recursive: true });
writeFileSync(outputDir + '/' + id + '.out', out);
