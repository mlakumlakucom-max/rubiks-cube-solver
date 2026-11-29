// Rubik's Cube solver — entry for rubiks-cube-solver-01-run-20261129.
// Herbert Kociemba's two-phase algorithm, implemented fresh here in one file:
// a scrambled cube is driven into the subgroup G1 (all corners and edges
// oriented, E-slice edges in the E-slice) and then solved inside G1. Phase 1
// uses twist / flip / slice coordinates with pairwise pruning tables; phase 2
// uses corner-permutation / UD-edge-permutation / slice-permutation coordinates
// with pairwise pruning tables. All tables are built once at startup from the
// six face turns, so the repository ships no lookup data at all.
//
// The search is deliberately stronger than "first solution under 22": after a
// first solution is found it keeps hunting for shorter totals, enumerating
// several phase-1 solutions per depth, ranking them by their phase-2 lower
// bound and trying to complete each within a shrinking total. Every budget is
// counted in search nodes, never the wall clock, so two runs of the program
// produce byte-identical output.
// Local run: MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------------------
// Tunable budgets (all deterministic node counts, never the clock).
// ---------------------------------------------------------------------------
/** Search nodes allowed per cube, quick pass plus improvement passes. */
const NODES_PER_CUBE = 30_000_000;
/** Phase-1 solutions enumerated per depth (d1 = 10 and 11 exhaust below this). */
const ENUM_QUICK = 10000;
/** Phase-1 solutions enumerated per depth in the improvement passes. */
const ENUM_IMPROVE = 10000;
/** Deepest phase-1 search. */
const MAX_D1 = 12;
/** Deepest phase-2 completion considered for a target total. */
const MAX_D2 = 18;
/** Shortest total worth hunting for (par is 14..16, so 16 is ambitious). */
const MIN_TARGET = 16;
/** First solution is accepted at this total at most. */
const FIRST_TOTAL = 22;

// ---------------------------------------------------------------------------
// Cube model. Faces U R F D L B; a move is face * 3 + power
// (0 = quarter clockwise, 1 = half turn, 2 = counter-clockwise quarter).
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
const MOVE_NAME = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

/** The six face turns as cubie permutations and orientation deltas. */
const BASIC: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[] }
const solvedCubie = (): Cubie => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});

/** Applies one face turn (BASIC[f]) to cubie c, in place. */
function applyFace(c: Cubie, f: number): void {
  const b = BASIC[f];
  const cp = new Array<number>(8); const co = new Array<number>(8);
  for (let to = 0; to < 8; to++) { const from = b.cp[to]; cp[to] = c.cp[from]; co[to] = (c.co[from] + b.co[to]) % 3; }
  const ep = new Array<number>(12); const eo = new Array<number>(12);
  for (let to = 0; to < 12; to++) { const from = b.ep[to]; ep[to] = c.ep[from]; eo[to] = (c.eo[from] + b.eo[to]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

/** Applies move m (face * 3 + power) to cubie c, in place. */
function applyMove(c: Cubie, m: number): void {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyFace(c, f);
}

function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Facelet parsing (Kociemba's 54-letter string, faces U R F D L B).
// ---------------------------------------------------------------------------
const fIdx = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)], [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)], [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)], [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)], [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)], [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)], [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)], [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates. Twist (corner orientation, 2187), flip (edge orientation,
// 2048), slice (which 4 of the 12 edge slots hold E-slice edges, 495),
// corner permutation (40320), UD-edge permutation (40320) and slice
// permutation (24). Every encode/decode pair below is an inverse, and every
// move table is built by applying the move to a representative cubie, so the
// tables are consistent by construction.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729, 2187];

function encodeTwist(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[6 - i];
  return t;
}
function decodeTwist(t: number, co: number[]): void {
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = (t / POW3[6 - i]) | 0; t -= co[i] * POW3[6 - i]; s += co[i]; }
  co[7] = (3 - (s % 3)) % 3;
}
function encodeFlip(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = (f << 1) | eo[i];
  return f;
}
function decodeFlip(f: number, eo: number[]): void {
  let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f & 1; f >>= 1; s += eo[i]; }
  eo[11] = s % 2;
}

/** Slice: 12-bit mask of the slots holding an E-slice edge <-> index 0..494.
 *  Index 0 is the solved mask (slice edges in slots 8..11), so the pruning
 *  BFS starts at the solved state. */
const SLICE_MASK_TO_IDX = new Int16Array(4096).fill(-1);
const SLICE_IDX_TO_MASK = new Int16Array(495);
{
  let idx = 0;
  const solvedMask = (1 << 8) | (1 << 9) | (1 << 10) | (1 << 11);
  SLICE_MASK_TO_IDX[solvedMask] = idx; SLICE_IDX_TO_MASK[idx] = solvedMask; idx++;
  for (let mask = 0; mask < 4096; mask++) {
    if (mask === solvedMask) continue;
    let bits = 0;
    for (let p = 0; p < 12; p++) if (mask & (1 << p)) bits++;
    if (bits === 4) { SLICE_MASK_TO_IDX[mask] = idx; SLICE_IDX_TO_MASK[idx] = mask; idx++; }
  }
}
function encodeSlice(ep: number[]): number {
  let mask = 0;
  for (let p = 0; p < 12; p++) if (ep[p] >= 8) mask |= 1 << p;
  return SLICE_MASK_TO_IDX[mask];
}
function decodeSlice(idx: number, ep: number[]): void {
  const mask = SLICE_IDX_TO_MASK[idx];
  let s = 8; let u = 0;
  for (let p = 0; p < 12; p++) ep[p] = (mask & (1 << p)) ? s++ : u++;
}

/** Lehmer code of a permutation (length n, values 0..n-1). */
function encodePerm(p: number[]): number {
  const n = p.length;
  let code = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    code += smaller * FACT[n - 1 - i];
  }
  return code;
}
function decodePerm(code: number, n: number, out: number[]): void {
  const pool = new Array<number>(n);
  for (let i = 0; i < n; i++) pool[i] = i;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (code / f) | 0;
    code -= k * f;
    out[i] = pool.splice(k, 1)[0];
  }
}

/** UD-edge permutation: order of edges 0..7 in slots 0..7 (phase 2 only). */
function encodeUDEdge(ep: number[]): number {
  return encodePerm(ep.slice(0, 8));
}
/** Slice permutation: order of edges 8..11 in slots 8..11 (phase 2 only). */
function encodeSlicePerm(ep: number[]): number {
  return encodePerm(ep.slice(8, 12).map((e) => e - 8));
}

// ---------------------------------------------------------------------------
// Move tables, built once by applying each move to a representative cubie.
// ---------------------------------------------------------------------------
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CORNER = 40320;
const N_SLICE_PERM = 24;
/** Phase-2 moves in the G1 subgroup: U U2 U' D D2 D' R2 L2 F2 B2. */
const MOVES2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

function buildMoveTables(): {
  twist: Int32Array; flip: Int32Array; slice: Int32Array;
  corner2: Int32Array; edge2: Int32Array; slicePerm2: Int32Array;
} {
  const twist = new Int32Array(N_TWIST * 18);
  const flip = new Int32Array(N_FLIP * 18);
  const slice = new Int32Array(N_SLICE * 18);
  const corner2 = new Int32Array(N_CORNER * 10);
  const edge2 = new Int32Array(N_CORNER * 10);
  const slicePerm2 = new Int32Array(N_SLICE_PERM * 10);
  const c = solvedCubie();
  const co = new Array<number>(8);
  const eo = new Array<number>(12);
  const ep = new Array<number>(12);
  const cp = new Array<number>(8);
  for (let t = 0; t < N_TWIST; t++) {
    decodeTwist(t, co);
    for (let m = 0; m < 18; m++) {
      c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = co.slice();
      c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      applyMove(c, m);
      twist[t * 18 + m] = encodeTwist(c.co);
    }
  }
  for (let f = 0; f < N_FLIP; f++) {
    decodeFlip(f, eo);
    for (let m = 0; m < 18; m++) {
      c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0];
      c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; c.eo = eo.slice();
      applyMove(c, m);
      flip[f * 18 + m] = encodeFlip(c.eo);
    }
  }
  for (let s = 0; s < N_SLICE; s++) {
    decodeSlice(s, ep);
    for (let m = 0; m < 18; m++) {
      c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0];
      c.ep = ep.slice(); c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      applyMove(c, m);
      slice[s * 18 + m] = encodeSlice(c.ep);
    }
  }
  for (let p = 0; p < N_CORNER; p++) {
    decodePerm(p, 8, cp);
    for (let k = 0; k < 10; k++) {
      c.cp = cp.slice(); c.co = [0, 0, 0, 0, 0, 0, 0, 0];
      c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      applyMove(c, MOVES2[k]);
      corner2[p * 10 + k] = encodePerm(c.cp);
    }
  }
  for (let p = 0; p < N_CORNER; p++) {
    decodePerm(p, 8, cp);
    for (let k = 0; k < 10; k++) {
      c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0];
      c.ep = cp.concat([8, 9, 10, 11]); c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      applyMove(c, MOVES2[k]);
      edge2[p * 10 + k] = encodeUDEdge(c.ep);
    }
  }
  for (let p = 0; p < N_SLICE_PERM; p++) {
    decodePerm(p, 4, cp);
    for (let k = 0; k < 10; k++) {
      c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0];
      c.ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(cp.slice(0, 4).map((e) => e + 8)); c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      applyMove(c, MOVES2[k]);
      slicePerm2[p * 10 + k] = encodeSlicePerm(c.ep);
    }
  }
  return { twist, flip, slice, corner2, edge2, slicePerm2 };
}

// ---------------------------------------------------------------------------
// Pruning tables: BFS depths from the solved coordinate pair.
// ---------------------------------------------------------------------------
function buildPrune(size: number, next: (i: number, m: number) => number, moves: number[]): Uint8Array {
  const depth = new Uint8Array(size).fill(255);
  depth[0] = 0;
  const queue = new Int32Array(size);
  let head = 0; let tail = 0;
  queue[tail++] = 0;
  let d = 0;
  while (head < tail) {
    d++;
    const levelEnd = tail;
    while (head < levelEnd) {
      const i = queue[head++];
      for (const m of moves) {
        const j = next(i, m);
        if (depth[j] === 255) { depth[j] = d; queue[tail++] = j; }
      }
    }
  }
  return depth;
}

const ALL18 = Array.from({ length: 18 }, (_, m) => m);
const ALL10 = Array.from({ length: 10 }, (_, k) => k);

interface Tables {
  twist: Int32Array; flip: Int32Array; slice: Int32Array;
  corner2: Int32Array; edge2: Int32Array; slicePerm2: Int32Array;
  pSliceTwist: Uint8Array; pSliceFlip: Uint8Array; pTwistFlip: Uint8Array;
  pCornerSlice: Uint8Array; pEdgeSlice: Uint8Array;
}

function buildTables(): Tables {
  const mt = buildMoveTables();
  const pSliceTwist = buildPrune(N_SLICE * N_TWIST, (i, m) => {
    const s = (i / N_TWIST) | 0; const t = i - s * N_TWIST;
    return mt.slice[s * 18 + m] * N_TWIST + mt.twist[t * 18 + m];
  }, ALL18);
  const pSliceFlip = buildPrune(N_SLICE * N_FLIP, (i, m) => {
    const s = (i / N_FLIP) | 0; const f = i - s * N_FLIP;
    return mt.slice[s * 18 + m] * N_FLIP + mt.flip[f * 18 + m];
  }, ALL18);
  const pTwistFlip = buildPrune(N_TWIST * N_FLIP, (i, m) => {
    const t = (i / N_FLIP) | 0; const f = i - t * N_FLIP;
    return mt.twist[t * 18 + m] * N_FLIP + mt.flip[f * 18 + m];
  }, ALL18);
  const pCornerSlice = buildPrune(N_CORNER * N_SLICE_PERM, (i, k) => {
    const cn = (i / N_SLICE_PERM) | 0; const sp = i - cn * N_SLICE_PERM;
    return mt.corner2[cn * 10 + k] * N_SLICE_PERM + mt.slicePerm2[sp * 10 + k];
  }, ALL10);
  const pEdgeSlice = buildPrune(N_CORNER * N_SLICE_PERM, (i, k) => {
    const e = (i / N_SLICE_PERM) | 0; const sp = i - e * N_SLICE_PERM;
    return mt.edge2[e * 10 + k] * N_SLICE_PERM + mt.slicePerm2[sp * 10 + k];
  }, ALL10);
  return { ...mt, pSliceTwist, pSliceFlip, pTwistFlip, pCornerSlice, pEdgeSlice };
}

// ---------------------------------------------------------------------------
// Search. A shared node counter bounds all work deterministically; when it
// runs out the search stops and the best solution found so far is kept.
// Move order is canonical: after a move on face f, the next move may not use
// face f, nor (when f is D, L or B) its opposite face — opposite-face turns
// commute, so only one order of each pair needs trying.
// ---------------------------------------------------------------------------
class Budget {
  nodes = 0;
  limit: number;
  out = false;
  constructor(limit: number) { this.limit = limit; }
  tick(): boolean {
    if (++this.nodes > this.limit) { this.out = true; return false; }
    return true;
  }
}

function faceAllowed(face: number, lastFace: number): boolean {
  if (lastFace === 6) return true;
  if (face === lastFace) return false;
  if (lastFace >= 3 && face === lastFace - 3) return false;
  return true;
}

interface Phase1Hit {
  moves: number[];
  corner: number; edge: number; slicePerm: number;
  h2: number;
  /** Largest phase-2 allowance already tried (and failed) for this hit. */
  triedAllow?: number;
}

class Solver {
  t: Tables;
  budget: Budget;
  /** Phase-2 end states already tried this cube, to skip duplicates. */
  tried = new Set<number>();

  constructor(t: Tables, budget: Budget) {
    this.t = t;
    this.budget = budget;
  }

  h1(twist: number, flip: number, slice: number): number {
    const a = this.t.pSliceTwist[slice * N_TWIST + twist];
    const b = this.t.pSliceFlip[slice * N_FLIP + flip];
    const c = this.t.pTwistFlip[twist * N_FLIP + flip];
    return a > b ? (a > c ? a : c) : (b > c ? b : c);
  }
  h2(corner: number, edge: number, sp: number): number {
    const a = this.t.pCornerSlice[corner * N_SLICE_PERM + sp];
    const b = this.t.pEdgeSlice[edge * N_SLICE_PERM + sp];
    return a > b ? a : b;
  }

  /** Enumerates phase-1 solutions (twist/flip/slice all zero) up to `cap` hits. */
  enumPhase1(twist: number, flip: number, slice: number, maxDepth: number, cap: number, out: Phase1Hit[], start: Cubie): void {
    const path: number[] = [];
    const dfs = (tw: number, fl: number, sl: number, depth: number, lastFace: number): void => {
      if (this.budget.out || out.length >= cap) return;
      if (!this.budget.tick()) return;
      if (tw === 0 && fl === 0 && sl === 0) {
        // Reached G1: record the end state and do not extend the path.
        const c = solvedCubie();
        c.cp = start.cp.slice(); c.co = start.co.slice(); c.ep = start.ep.slice(); c.eo = start.eo.slice();
        for (const m of path) applyMove(c, m);
        const corner = encodePerm(c.cp);
        const edge = encodeUDEdge(c.ep);
        const sp = encodeSlicePerm(c.ep);
        const key = (corner * N_CORNER + edge) * N_SLICE_PERM + sp;
        if (!this.tried.has(key)) {
          this.tried.add(key);
          out.push({ moves: path.slice(), corner, edge, slicePerm: sp, h2: this.h2(corner, edge, sp) });
        }
        return;
      }
      if (depth === 0) return;
      const h = this.h1(tw, fl, sl);
      if (h > depth) return;
      for (let face = 0; face < 6; face++) {
        if (!faceAllowed(face, lastFace)) continue;
        for (let power = 0; power < 3; power++) {
          const m = face * 3 + power;
          const ntw = this.t.twist[tw * 18 + m];
          const nfl = this.t.flip[fl * 18 + m];
          const nsl = this.t.slice[sl * 18 + m];
          path.push(m);
          dfs(ntw, nfl, nsl, depth - 1, face);
          path.pop();
          if (this.budget.out || out.length >= cap) return;
        }
      }
    };
    dfs(twist, flip, slice, maxDepth, 6);
  }

  /** First phase-2 completion of (corner, edge, sp) within `limit` moves, or null. */
  searchPhase2(corner: number, edge: number, sp: number, limit: number, lastFace: number): number[] | null {
    const path: number[] = [];
    const dfs = (cn: number, ed: number, s: number, depth: number, lf: number): boolean => {
      if (this.budget.out) return false;
      if (!this.budget.tick()) return false;
      if (cn === 0 && ed === 0 && s === 0) return true;
      if (depth === 0) return false;
      if (this.h2(cn, ed, s) > depth) return false;
      for (let k = 0; k < 10; k++) {
        const m = MOVES2[k];
        const face = (m / 3) | 0;
        if (!faceAllowed(face, lf)) continue;
        const ncn = this.t.corner2[cn * 10 + k];
        const ned = this.t.edge2[ed * 10 + k];
        const nsp = this.t.slicePerm2[s * 10 + k];
        path.push(m);
        if (dfs(ncn, ned, nsp, depth - 1, face)) return true;
        path.pop();
        if (this.budget.out) return false;
      }
      return false;
    };
    return dfs(corner, edge, sp, limit, lastFace) ? path.slice() : null;
  }

  /** Solves one cube; returns the best move list found (possibly empty). */
  solve(start: Cubie): number[] {
    const twist0 = encodeTwist(start.co);
    const flip0 = encodeFlip(start.eo);
    const slice0 = encodeSlice(start.ep);
    if (twist0 === 0 && flip0 === 0 && slice0 === 0 && isSolved(start)) return [];
    const h1min = this.h1(twist0, flip0, slice0);
    let best: number[] | null = null;

    // Phase-1 hits are enumerated once per depth and reused across targets.
    const hitCache = new Map<number, Phase1Hit[]>();
    const getHits = (d1: number, cap: number): Phase1Hit[] => {
      let hits = hitCache.get(d1);
      if (hits === undefined) {
        hits = [];
        this.enumPhase1(twist0, flip0, slice0, d1, cap, hits, start);
        hits.sort((a, b) => a.h2 - b.h2 || a.moves.length - b.moves.length);
        hitCache.set(d1, hits);
      }
      return hits;
    };

    const tryTarget = (total: number, cap: number): boolean => {
      // Phase-1 depth d1, phase-2 allowance total - d1.
      for (let d1 = Math.max(h1min, total - MAX_D2); d1 <= Math.min(MAX_D1, total); d1++) {
        if (this.budget.out) return false;
        const hits = getHits(d1, cap);
        for (const hit of hits) {
          if (this.budget.out) return false;
          const allow = total - hit.moves.length;
          if (allow < hit.h2) continue;
          // A hit that already failed with an allowance this large or larger
          // cannot complete within a smaller one: phase-2 search is complete
          // within its limit, so do not retry it.
          if (hit.triedAllow !== undefined && hit.triedAllow >= allow) continue;
          const lastFace = hit.moves.length === 0 ? 6 : (hit.moves[hit.moves.length - 1] / 3) | 0;
          const tail = this.searchPhase2(hit.corner, hit.edge, hit.slicePerm, Math.min(allow, MAX_D2), lastFace);
          if (tail !== null) {
            const sol = hit.moves.concat(tail);
            if (best === null || sol.length < best.length) best = sol;
            return true;
          }
          hit.triedAllow = allow;
        }
      }
      return false;
    };

    // Quick pass: first solution of at most FIRST_TOTAL moves.
    tryTarget(FIRST_TOTAL, ENUM_QUICK);
    // Improvement passes: shrink the target one move at a time while the
    // node budget lasts. A miss at one target can be an enumeration-cap miss,
    // so a miss does not stop the hunt for the next target down.
    if (best !== null) {
      for (let target = best.length - 1; target >= MIN_TARGET; target--) {
        if (this.budget.out) break;
        tryTarget(target, ENUM_IMPROVE);
      }
    }
    return best ?? [];
  }
}

// ---------------------------------------------------------------------------
// Main: read every cube, solve it, write its solution.
// ---------------------------------------------------------------------------
function main(): void {
  const tables = buildTables();
  for (const id of readdirSync(I).sort()) {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(text);
    let moves: number[] = [];
    if (cube !== null) {
      const budget = new Budget(NODES_PER_CUBE);
      const solver = new Solver(tables, budget);
      moves = solver.solve(cube);
      // Safety net: never emit a move list that does not solve the cube.
      const check = solvedCubie();
      check.cp = cube.cp.slice(); check.co = cube.co.slice(); check.ep = cube.ep.slice(); check.eo = cube.eo.slice();
      for (const m of moves) applyMove(check, m);
      if (!isSolved(check)) moves = [];
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(MOVE_NAME).join(' ') + '\n');
  }
}

main();
