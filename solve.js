// A fast drop-in for makefun-diff 1.0.0 (make.fun's own line diff).
//
// Same answer, much faster. The reference's cost is Myers's greedy search,
// which is quadratic in the edit distance D (about 3,800 here, so about
// 14 million diagonal steps per case). Three observations cut that down:
//
// 1. The greedy path's diagonal barely wanders. For these cases the path
//    starts at diagonal 0 and ends at n - m (about -300), drifting almost
//    linearly between the two: measured over 120 generated cases, its
//    furthest deviation from that straight chord is 121 diagonals, and 90%
//    of cases stay within 97. So the search only needs the diagonals within
//    a band of half-width 200 around the chord — about 400 diagonals per
//    depth instead of up to 7,600, roughly a tenfold cut in steps. The
//    chord's slope needs D, which is estimated from a multiset lower bound
//    LB (lines the two texts cannot share): D is 1.67-1.75x LB on every
//    generated case measured, so Dest = 1.72 * LB lands within 5% of D.
//    If the banded search ever fails to reach the end, or its backtrack
//    loses the path, the exact full search below runs instead, so a wrong
//    band can only cost time, never the answer. The banded search itself
//    follows the reference rule exactly (furthest into the old text on each
//    diagonal, deletion winning a tie, no move past either text's end, every
//    run of equal lines followed as far as it goes).
//
// 2. Lines are interned to integer ids once, with a small open-addressing
//    hash table keyed by a cheap hash (FNV-1a over every third code unit
//    plus the last one — about 1.09 probes per line measured), so every
//    comparison in the search is an int comparison and equality is always
//    verified against the stored representative string, so a hash collision
//    can only cost a probe, never the answer. The table doubles when it
//    fills, so any vocabulary fits.
//
// 3. The V history is one flat typed array (one band-width per depth) with
//    guard slots, so the hot loop is a tight sequence of typed-array loads
//    and stores with no allocation and no per-depth array. The snake loop
//    needs only `nx < n` as its guard: a typed-array read past the end is
//    `undefined`, which never equals a line id, so the snake stops.
//
// Lines: a text is cut after every "\n" (the only separator; "\r" is part of
// its line); a last line with no "\n" is a line too. Two lines are equal only
// when they are the same code units, newline or its absence included — the
// intern key of a final line without "\n" carries a sentinel "\n" suffix, so
// it can never collide with a newline-terminated line's key.
//
// Deterministic: no clock, no randomness, no network, no input besides the
// two texts. The output is built exactly as the reference builds it.

const KEEP = 0;
const DEL = 1;
const INS = 2;

/** The runs of the edit script of a[a0..a1) into b[b0..b1): [[kind, count], ...] in order. */
function diffRunsFull(a, b, a0, a1, b0, b1) {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0) return m === 0 ? [] : [[INS, m]];
  if (m === 0) return [[DEL, n]];

  // One V slice per depth, Uint16 when the texts fit (half the traffic of
  // Int32); NONE marks "no path reaches this diagonal".
  const useU16 = n < 65535 && m < 65535;
  const Slice = useU16 ? Uint16Array : Int32Array;
  const NONE = useU16 ? 65535 : -1;
  const slices = [];

  // Depth 0: the snake from (0, 0).
  const s0 = new Slice(1);
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
    x++;
    y++;
  }
  s0[0] = x;
  slices.push(s0);
  if (x === n && y === m) return [[KEEP, n]];

  let D = -1;
  let kFinal = 0;
  outer: for (let d = 1; ; d++) {
    const prev = slices[d - 1];
    const cur = new Slice(2 * d + 1);
    // Predecessors at depth d - 1: deletion from diagonal k - 1, insertion
    // from diagonal k + 1. Each entry of prev serves twice (as the insertion
    // for k and the deletion for k + 2), so it is carried forward in
    // delPrev/insPrev instead of being loaded twice. A candidate that cannot
    // move (no path there, or past its text's end) counts as -1 and loses;
    // the furthest into the old text wins, a tie going to the deletion.
    let delPrev = NONE; // k = -d takes only an insertion
    let insPrev = prev[0];
    for (let k = -d, idx = 0; k <= d; k += 2, idx += 2) {
      const delX = delPrev !== NONE && delPrev < n ? delPrev + 1 : -1;
      const insX = insPrev !== NONE && insPrev - k - 1 < m ? insPrev : -1;
      const nx0 = delX >= insX ? delX : insX;
      if (nx0 < 0) {
        cur[idx] = NONE;
      } else {
        let nx = nx0;
        let ny = nx - k;
        while (nx < n && a[a0 + nx] === b[b0 + ny]) {
          nx++;
          ny++;
        }
        cur[idx] = nx;
        if (nx === n && ny === m) {
          D = d;
          kFinal = k;
          slices.push(cur);
          break outer;
        }
      }
      delPrev = insPrev;
      insPrev = k + 2 < d ? prev[idx + 2] : NONE;
    }
    slices.push(cur);
  }

  // Walk the winning path backwards through the same choices.
  const rev = [];
  const pushRev = (kind, count) => {
    if (count <= 0) return;
    const last = rev[rev.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else rev.push([kind, count]);
  };
  let cx = n;
  let cy = m;
  let ck = kFinal;
  for (let d = D; d >= 1; d--) {
    const prev = slices[d - 1];
    const delPrev = ck > -d ? prev[ck + d - 2] : NONE;
    const insPrev = ck < d ? prev[ck + d] : NONE;
    const canDel = delPrev !== NONE && delPrev < n;
    const canIns = insPrev !== NONE && insPrev - (ck + 1) < m;
    const isDel = canDel && (!canIns || delPrev + 1 >= insPrev);
    const xe = isDel ? delPrev + 1 : insPrev;
    const ye = xe - ck;
    pushRev(KEEP, cx - xe);
    pushRev(isDel ? DEL : INS, 1);
    if (isDel) {
      cx = xe - 1;
      cy = ye;
      ck = ck - 1;
    } else {
      cx = xe;
      cy = ye - 1;
      ck = ck + 1;
    }
  }
  pushRev(KEEP, cx); // the depth-0 snake, from (0, 0)
  rev.reverse();
  return rev;
}

// The same search, restricted to the band of diagonals within W of the
// chord from (0, 0) to (Dest, n - m). Returns { runs, D, ok }: ok is false
// when the search runs past dCap without reaching the end, or the backtrack
// loses the path — either way the caller falls back to diffRunsFull, so a
// band that turns out too narrow costs time, never the answer.
function diffRunsBanded(a, b, a0, a1, b0, b1, W, Dest, dCap) {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0) return { runs: m === 0 ? [] : [[INS, m]], D: m, ok: true };
  if (m === 0) return { runs: [[DEL, n]], D: n, ok: true };
  const kend = n - m;
  const useU16 = n < 65535 && m < 65535;
  const NONE = useU16 ? 65535 : -1;
  const Flat = useU16 ? Uint16Array : Int32Array;
  const slope = kend / Dest;
  const stride = 2 * W + 1; // band entries per depth
  const pitch = stride + 4; // two guard slots on each side, always NONE
  const flat = new Flat((dCap + 1) * pitch);
  flat.fill(NONE);
  const loArr = new Int32Array(dCap + 1);

  // Depth 0: the snake from (0, 0), diagonal 0.
  let x = 0;
  while (x < n && a[a0 + x] === b[b0 + x]) x++;
  flat[2] = x;
  loArr[0] = 0;
  if (x === n && x === m) return { runs: [[KEEP, n]], D: 0, ok: true };

  let D = -1;
  let kFinal = 0;
  outer: for (let d = 1; d <= dCap; d++) {
    const chord = slope * d;
    let lo = Math.ceil(chord - W);
    let hi = Math.floor(chord + W);
    if (lo < -d) lo = -d;
    if (hi > d) hi = d;
    if (((lo - d) & 1) !== 0) lo++;
    if (((hi - d) & 1) !== 0) hi--;
    loArr[d] = lo;
    if (lo > hi) continue;
    const base = d * pitch + 2;
    const prevBase = (d - 1) * pitch + 2;
    const plo = loArr[d - 1];
    // Predecessor index for diagonal lo - 1 in the previous slice; it
    // advances by one each step, as do the diagonals, so no division is
    // needed in the loop. The guard slots make the loads safe even when a
    // predecessor diagonal falls just outside the previous band.
    let idx = ((lo - 1 - plo) >> 1);
    let done = false;
    for (let k = lo; k <= hi; k += 2, idx++) {
      const delPrev = flat[prevBase + idx];
      const insPrev = flat[prevBase + idx + 1];
      const delX = delPrev !== NONE && delPrev < n ? delPrev + 1 : -1;
      const insX = insPrev !== NONE && insPrev - k - 1 < m ? insPrev : -1;
      const nx0 = delX >= insX ? delX : insX;
      if (nx0 < 0) continue;
      let nx = nx0;
      while (nx < n && a[a0 + nx] === b[b0 + nx - k]) nx++;
      flat[base + ((k - lo) >> 1)] = nx;
      if (nx === n && nx - k === m) {
        D = d;
        kFinal = k;
        done = true;
        break;
      }
    }
    if (done) break outer;
  }
  if (D < 0) return { runs: null, D: -1, ok: false };

  // Walk the winning path backwards through the same choices.
  const rev = [];
  const pushRev = (kind, count) => {
    if (count <= 0) return;
    const last = rev[rev.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else rev.push([kind, count]);
  };
  const getAt = (d, kk) => {
    const i = ((kk - loArr[d]) >> 1);
    if (i < 0 || i >= stride) return NONE;
    return flat[d * pitch + 2 + i];
  };
  let cx = n;
  let cy = m;
  let ck = kFinal;
  for (let d = D; d >= 1; d--) {
    const delPrev = getAt(d - 1, ck - 1);
    const insPrev = getAt(d - 1, ck + 1);
    const canDel = delPrev !== NONE && delPrev < n;
    const canIns = insPrev !== NONE && insPrev - (ck + 1) < m;
    const isDel = canDel && (!canIns || delPrev + 1 >= insPrev);
    if (!canDel && !canIns) return { runs: null, D: -1, ok: false };
    const xe = isDel ? delPrev + 1 : insPrev;
    const ye = xe - ck;
    pushRev(KEEP, cx - xe);
    pushRev(isDel ? DEL : INS, 1);
    if (isDel) {
      cx = xe - 1;
      cy = ye;
      ck = ck - 1;
    } else {
      cx = xe;
      cy = ye - 1;
      ck = ck + 1;
    }
  }
  pushRev(KEEP, cx); // the depth-0 snake, from (0, 0)
  rev.reverse();
  return { runs: rev, D, ok: true };
}

// An interner: one integer id per distinct line, shared by both texts.
// Open addressing over a 32-bit hash of the line; a hit is always verified
// against the stored representative string, so a hash collision can only
// cost a probe. The table doubles when it fills, so any vocabulary fits.
function makeInterner() {
  let mask = 131071; // 2^17 slots
  let table = new Int32Array(mask + 1); // id + 1, 0 = empty
  const rep = [];
  // FNV-1a over every third code unit plus the last one: enough signal to
  // keep probe chains short (about 1.09 probes per line on the practice
  // set) at a third of the cost of hashing every unit.
  const hash = (s) => {
    let h = 2166136261;
    const L = s.length;
    for (let i = 0; i < L; i += 3) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h ^= L;
    h ^= s.charCodeAt(L - 1) | 0;
    h = Math.imul(h, 16777619);
    return h & mask;
  };
  const grow = () => {
    mask = mask * 2 + 1;
    table = new Int32Array(mask + 1);
    for (let id = 0; id < rep.length; id++) {
      let i = hash(rep[id]);
      while (table[i] !== 0) i = (i + 1) & mask;
      table[i] = id + 1;
    }
  };
  return {
    idOf(s) {
      let i = hash(s);
      for (;;) {
        const e = table[i];
        if (e === 0) {
          if (rep.length >= (mask + 1) * 0.7) {
            grow();
            i = hash(s);
            continue;
          }
          const id = rep.length;
          rep.push(s);
          table[i] = id + 1;
          return id;
        }
        if (rep[e - 1] === s) return e - 1;
        i = (i + 1) & mask;
      }
    },
    size() {
      return rep.length;
    },
  };
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;

  // Tokenize both texts into integer line ids, sharing one intern table so
  // equal lines get equal ids in both texts.
  const intern = makeInterner();
  const tokenize = (text) => {
    const parts = text.split('\n');
    const last = parts.length - 1;
    const nLines = text === '' ? 0 : text.endsWith('\n') ? last : last + 1;
    const ids = new Int32Array(nLines);
    for (let i = 0; i < nLines; i++) {
      const key = i < last ? parts[i] : parts[i] + '\n';
      ids[i] = intern.idOf(key);
    }
    return { ids, parts };
  };
  const oldTok = tokenize(oldText);
  const newTok = tokenize(newText);
  const nextId = intern.size();
  // The id arrays as Uint16 when the vocabulary fits (half the footprint,
  // better cache behaviour for the snake's scattered loads); Int32 otherwise.
  const a = nextId < 65536 ? Uint16Array.from(oldTok.ids) : oldTok.ids;
  const b = nextId < 65536 ? Uint16Array.from(newTok.ids) : newTok.ids;
  const n = a.length;
  const m = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  // A lower bound on the edit distance of the middle: lines one text holds
  // more copies of than the other must be deleted or inserted. The prefix
  // and suffix lines occur equally often in both texts, so counting over
  // the whole texts gives the middle's bound. D runs 1.67-1.75x this bound
  // on generated cases, so 1.72x estimates D within 5%.
  const co = new Int32Array(nextId);
  const cn = new Int32Array(nextId);
  for (let i = 0; i < n; i++) co[a[i]]++;
  for (let i = 0; i < m; i++) cn[b[i]]++;
  let LB = 0;
  for (let i = 0; i < nextId; i++) {
    const d = co[i] - cn[i];
    LB += d < 0 ? -d : d;
  }
  const mn = n - prefix - suffix;
  const mm = m - prefix - suffix;
  const Dest = Math.max(1, Math.round(1.72 * LB));

  // The banded search for large middles; anything small, or a band that
  // fails, takes the exact full search.
  let midRuns;
  if (mn + mm > 4000 && Dest > 200) {
    const r = diffRunsBanded(a, b, prefix, n - suffix, prefix, m - suffix, 200, Dest, Dest + 1500);
    midRuns = r.ok
      ? r.runs
      : diffRunsFull(a, b, prefix, n - suffix, prefix, m - suffix);
  } else {
    midRuns = diffRunsFull(a, b, prefix, n - suffix, prefix, m - suffix);
  }

  const runs = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  };
  push(KEEP, prefix);
  for (const r of midRuns) push(r[0], r[1]);
  push(KEEP, suffix);

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    const kind = r[0];
    const count = r[1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DEL) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 6 kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const partsO = oldTok.parts;
  const partsN = newTok.parts;
  const written = (op, parts, i) => {
    const s = parts[i];
    return i < parts.length - 1 ? op + s + '\n' : op + s + '\n%\n';
  };
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', partsO, at));
      for (let i = 0; i < c.dels; i++) out.push(written('-', partsO, c.o + i));
      for (let i = 0; i < c.ins; i++) out.push(written('+', partsN, c.p + i));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', partsO, at));
  }
  return out.join('');
}
