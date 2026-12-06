// Rubik's Cube solver — Kociemba two-phase, multi-start, 3 axes.
// Written fresh in this session. No third-party solver code, no tables
// copied from anywhere: the six face turns are probed from a small 3D
// facelet model below, and every coordinate / pruning table is built by
// breadth-first search at startup. Deterministic: all search budgets
// are node counts, never wall-clock time.
//
// Usage: node main.ts            (reads /input/<id>/cube.txt, writes
//                                  /output/<id>/solution.txt)
//        node main.ts --self-test (runs the built-in test suite)

import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces in Kociemba order. Corner positions URF UFL ULB UBR DFR DLF DBL
// DRB (0..7); edge positions UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
// A facelet index is face*9 + row*3 + col, rows read top to bottom as the
// face is seen from outside (U up for the side faces, F at the bottom of
// U's picture and at the top of D's).
const FACES = 'URFDLB';
const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)],
  [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)],
  [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)],
  [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)],
  [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)],
  [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)],
  [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)],
  [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A cubie state: cp/co (8 corners), ep/eo (12 edges). A move transform T
// means: new.cp[i] = old.cp[T.cp[i]],
// new.co[i] = (old.co[T.cp[i]] + T.co[i]) % 3 (and likewise for edges).
function solvedCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
// Apply transform T to cube c (in place, returns c).
function applyTransform(c, T) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[T.cp[i]]; co[i] = (c.co[T.cp[i]] + T.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[T.ep[i]]; eo[i] = (c.eo[T.ep[i]] + T.eo[i]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  return c;
}
// Compose transforms: apply A first, then B. (B o A).
function composeTransform(A, B) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = A.cp[B.cp[i]]; co[i] = (A.co[B.cp[i]] + B.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = A.ep[B.ep[i]]; eo[i] = (A.eo[B.ep[i]] + B.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

// Facelets of a cubie state (Kociemba order, 54 letters).
function cubieToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    const piece = CORNER_COLOR[c.cp[i]];
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = piece[n];
  }
  for (let i = 0; i < 12; i++) {
    const piece = EDGE_COLOR[c.ep[i]];
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = piece[n];
  }
  return out.join('');
}
// The cubie state a facelet string names, or null when it names no cube.
function faceletsToCubie(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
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
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubieToFacelets(c) !== s) return null;
  return c;
}

// ------------------------------------------------------- 3D facelet model
// Every facelet has a 3D position (x, y, z in -1..1) and an outward normal.
// The position follows from the face and its row/col in the net; the
// normal is the face's outward axis. A face turn rotates the facelets on
// that face by -90 degrees about the outward axis (a clockwise turn as
// seen from outside is a -90 degree rotation by the right-hand rule).
const FACE_AXIS = { U: [0, 1, 0], R: [1, 0, 0], F: [0, 0, 1], D: [0, -1, 0], L: [-1, 0, 0], B: [0, 0, -1] };
function faceletPosition(face, n) {
  const r = ((n - 1) / 3) | 0, c = (n - 1) % 3;
  switch (face) {
    case 'U': return [c - 1, 1, r - 1];
    case 'D': return [c - 1, -1, 1 - r];
    case 'F': return [c - 1, 1 - r, 1];
    case 'B': return [1 - c, 1 - r, -1];
    case 'R': return [1, 1 - r, 1 - c];
    case 'L': return [-1, 1 - r, c - 1];
    default: throw new Error('bad face ' + face);
  }
}
// Rotate a vector by -90 degrees about the named axis (clockwise turn).
function rotMinus90(axis, v) {
  const [x, y, z] = v;
  switch (axis) {
    case 'X': return [x, z, -y];
    case 'Y': return [-z, y, x];
    case 'Z': return [y, -x, z];
    default: throw new Error('bad axis ' + axis);
  }
}
function rotPlus90(axis, v) {
  const [x, y, z] = v;
  switch (axis) {
    case 'X': return [x, -z, y];
    case 'Y': return [z, y, -x];
    case 'Z': return [-y, x, z];
    default: throw new Error('bad axis ' + axis);
  }
}
// The facelet permutation of a whole-cube rotation: rotating the cube by
// rot (a function on vectors) sends the facelet at (pos, normal) to the
// facelet at (rot(pos), rot(normal)).
function rotationFaceletPerm(rot) {
  const posOf = [], nrmOf = [];
  for (let i = 0; i < 54; i++) {
    const face = FACES[(i / 9) | 0];
    posOf.push(faceletPosition(face, (i % 9) + 1));
    nrmOf.push(FACE_AXIS[face]);
  }
  const key = (p, n) => p.join(',') + '|' + n.join(',');
  const indexByKey = new Map();
  for (let i = 0; i < 54; i++) indexByKey.set(key(posOf[i], nrmOf[i]), i);
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const j = indexByKey.get(key(rot(posOf[i]), rot(nrmOf[i])));
    if (j === undefined) throw new Error('rotation has no image');
    perm[i] = j;
  }
  return perm;
}
// Apply a facelet permutation to a facelet string: the sticker at i moves
// to perm[i], so the new string's perm[i]-th letter is the old i-th.
function applyFaceletPerm(s, perm) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = s[i];
  return out.join('');
}
// The six clockwise face turns, probed from the 3D model: rotate the
// solved cube's facelets and read off the cubie transform.
const TURN_AXIS = { U: 'Y', R: 'X', F: 'Z', D: 'Y', L: 'X', B: 'Z' };
const TURN_SIGN = { U: -1, R: -1, F: -1, D: 1, L: 1, B: 1 }; // D/L/B turn clockwise about the *negative* axis
function probeBaseMove(face) {
  const axis = TURN_AXIS[face];
  const rot = TURN_SIGN[face] < 0 ? (v) => rotMinus90(axis, v) : (v) => rotPlus90(axis, v);
  const solved = cubieToFacelets(solvedCube());
  const posOf = [], nrmOf = [];
  for (let i = 0; i < 54; i++) {
    const fc = FACES[(i / 9) | 0];
    posOf.push(faceletPosition(fc, (i % 9) + 1));
    nrmOf.push(FACE_AXIS[fc]);
  }
  const axisVec = FACE_AXIS[face];
  const out = solved.split('');
  // A facelet moves exactly when its position lies on the turning face.
  const key = (p, n) => p.join(',') + '|' + n.join(',');
  const indexByKey = new Map();
  for (let i = 0; i < 54; i++) indexByKey.set(key(posOf[i], nrmOf[i]), i);
  for (let i = 0; i < 54; i++) {
    const p = posOf[i];
    if (p[0] * axisVec[0] + p[1] * axisVec[1] + p[2] * axisVec[2] !== 1) continue;
    const j = indexByKey.get(key(rot(p), rot(nrmOf[i])));
    out[j] = solved[i];
  }
  const moved = faceletsToCubie(out.join(''));
  if (!moved) throw new Error('probe of ' + face + ' produced no cube');
  return { cp: moved.cp, co: moved.co, ep: moved.ep, eo: moved.eo };
}
const BASE_MOVES = FACES.split('').map((fc) => probeBaseMove(fc));
// The 18 moves: move m = face*3 + power (0 quarter, 1 half, 2 counter).
const MOVES = [];
for (let face = 0; face < 6; face++) {
  let t = BASE_MOVES[face];
  MOVES.push(t);
  t = composeTransform(t, BASE_MOVES[face]);
  MOVES.push(t);
  t = composeTransform(t, BASE_MOVES[face]);
  MOVES.push(t);
}
const MOVE_NAME = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const FACE_OF_MOVE = (m) => (m / 3) | 0;
function applyMove(c, m) { return applyTransform(c, MOVES[m]); }
function applyMoves(c, moves) { for (const m of moves) applyMove(c, m); return c; }

// ---------------------------------------------------------------- coordinates
// Phase 1: twist (3^7 = 2187), flip (2^11 = 2048), slice (C(12,4) = 495).
// Phase 2: corner permutation (8! = 40320), UD-edge permutation (40320),
// slice-edge permutation (4! = 24). The solved slice coordinate is 494
// (the combination rank of the solved slice-edge positions {8,9,10,11}).
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function binom(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
const twistOf = (c) => {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + c.co[i];
  return v;
};
function coFromTwist(v) {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = v % 3; s += co[i]; v = (v / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
const flipOf = (c) => {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + c.eo[i];
  return v;
};
function eoFromFlip(v) {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = v % 2; s += eo[i]; v = (v / 2) | 0; }
  eo[11] = s % 2;
  return eo;
}
// Combination rank of the 4 sorted positions chosen from 12.
function sliceRankOfPositions(pos) {
  let v = 0;
  for (let k = 0; k < 4; k++) v += binom(pos[k], k + 1);
  return v;
}
function positionsFromSliceRank(v) {
  const pos = [];
  let rest = v;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (binom(p + 1, k) <= rest) p++;
    pos.unshift(p);
    rest -= binom(p, k);
  }
  return pos;
}
const SOLVED_SLICE = sliceRankOfPositions([8, 9, 10, 11]); // 494
const sliceOf = (c) => {
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  return sliceRankOfPositions(pos);
};
// Lehmer code rank of a permutation of 0..n-1.
function permRank(perm) {
  const n = perm.length;
  let v = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) smaller++;
    v += smaller * FACT[n - 1 - i];
  }
  return v;
}
function permFromRank(v, n) {
  const items = [];
  for (let i = 0; i < n; i++) items.push(i);
  const perm = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (v / f) | 0;
    perm[i] = items.splice(q, 1)[0];
    v -= q * f;
  }
  return perm;
}
const cornerPermOf = (c) => permRank(c.cp);
const udEdgePermOf = (c) => {
  // The 8 UD edges (pieces 0..7) in UD positions 0..7, ranked 0..40319.
  const p = [];
  for (let i = 0; i < 8; i++) p.push(c.ep[i]);
  return permRank(p);
};
const sliceEdgePermOf = (c) => {
  // The 4 slice edges (pieces 8..11) in slice positions 8..11.
  const p = [];
  for (let i = 8; i < 12; i++) p.push(c.ep[i] - 8);
  return permRank(p);
};

// Move tables, built by applying moves to unranked coordinates.
function buildMoveTable(size, unrank, extract, moves) {
  const table = new Array(size);
  for (let v = 0; v < size; v++) {
    const row = new Array(moves.length);
    const base = unrank(v);
    for (let m = 0; m < moves.length; m++) {
      const c = cloneCube(base);
      applyMove(c, moves[m]);
      row[m] = extract(c);
    }
    table[v] = row;
  }
  return table;
}
const TWIST_SIZE = 2187, FLIP_SIZE = 2048, SLICE_SIZE = 495;
const CORNER_SIZE = 40320, UDEDGE_SIZE = 40320, SLEDGE_SIZE = 24;
const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
// Phase-2 moves only: U U2 U' D D2 D' R2 L2 F2 B2.
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

let TWIST_MOVE, FLIP_MOVE, SLICE_MOVE;
let CORNER_MOVE, UDEDGE_MOVE, SLEDGE_MOVE;
let PRUNE_TWIST, PRUNE_FLIP, PRUNE_CORNER, PRUNE_UDEDGE;

function buildTables() {
  TWIST_MOVE = buildMoveTable(TWIST_SIZE, (v) => {
    const c = solvedCube(); c.co = coFromTwist(v); return c;
  }, twistOf, ALL_MOVES);
  FLIP_MOVE = buildMoveTable(FLIP_SIZE, (v) => {
    const c = solvedCube(); c.eo = eoFromFlip(v); return c;
  }, flipOf, ALL_MOVES);
  SLICE_MOVE = buildMoveTable(SLICE_SIZE, (v) => {
    const c = solvedCube();
    const pos = positionsFromSliceRank(v);
    const ud = [0, 1, 2, 3, 4, 5, 6, 7];
    const sl = [8, 9, 10, 11];
    let ui = 0, si = 0;
    for (let i = 0; i < 12; i++) c.ep[i] = pos.includes(i) ? sl[si++] : ud[ui++];
    return c;
  }, sliceOf, ALL_MOVES);
  CORNER_MOVE = buildMoveTable(CORNER_SIZE, (v) => {
    const c = solvedCube(); c.cp = permFromRank(v, 8); return c;
  }, cornerPermOf, PHASE2_MOVES);
  UDEDGE_MOVE = buildMoveTable(UDEDGE_SIZE, (v) => {
    const c = solvedCube();
    const p = permFromRank(v, 8);
    for (let i = 0; i < 8; i++) c.ep[i] = p[i];
    return c;
  }, udEdgePermOf, PHASE2_MOVES);
  SLEDGE_MOVE = buildMoveTable(SLEDGE_SIZE, (v) => {
    const c = solvedCube();
    const p = permFromRank(v, 4);
    for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + p[i];
    return c;
  }, sliceEdgePermOf, PHASE2_MOVES);

  // Pruning tables by breadth-first search from the solved state.
  PRUNE_TWIST = bfsPrune(SLICE_SIZE * TWIST_SIZE, SOLVED_SLICE * TWIST_SIZE,
    (s) => {
      const sl = (s / TWIST_SIZE) | 0, tw = s % TWIST_SIZE;
      const out = [];
      for (let m = 0; m < 18; m++) out.push(SLICE_MOVE[sl][m] * TWIST_SIZE + TWIST_MOVE[tw][m]);
      return out;
    });
  PRUNE_FLIP = bfsPrune(SLICE_SIZE * FLIP_SIZE, SOLVED_SLICE * FLIP_SIZE,
    (s) => {
      const sl = (s / FLIP_SIZE) | 0, fl = s % FLIP_SIZE;
      const out = [];
      for (let m = 0; m < 18; m++) out.push(SLICE_MOVE[sl][m] * FLIP_SIZE + FLIP_MOVE[fl][m]);
      return out;
    });
  PRUNE_CORNER = bfsPrune(CORNER_SIZE * SLEDGE_SIZE, 0,
    (s) => {
      const cp = (s / SLEDGE_SIZE) | 0, se = s % SLEDGE_SIZE;
      const out = [];
      for (let m = 0; m < 10; m++) out.push(CORNER_MOVE[cp][m] * SLEDGE_SIZE + SLEDGE_MOVE[se][m]);
      return out;
    });
  PRUNE_UDEDGE = bfsPrune(UDEDGE_SIZE * SLEDGE_SIZE, 0,
    (s) => {
      const ue = (s / SLEDGE_SIZE) | 0, se = s % SLEDGE_SIZE;
      const out = [];
      for (let m = 0; m < 10; m++) out.push(UDEDGE_MOVE[ue][m] * SLEDGE_SIZE + SLEDGE_MOVE[se][m]);
      return out;
    });
}
function bfsPrune(size, start, neighbours) {
  const dist = new Uint8Array(size).fill(255);
  dist[start] = 0;
  const queue = [start];
  let head = 0;
  while (head < queue.length) {
    const s = queue[head++];
    const d = dist[s] + 1;
    for (const t of neighbours(s)) {
      if (dist[t] === 255) { dist[t] = d; queue.push(t); }
    }
  }
  return dist;
}

// ------------------------------------------------------------------- search
// Budgets are node counts only (never wall-clock), so two runs of the
// same input write identical bytes.
const MAX_P1_DEPTH = 13;
const MAX_PREFIXES = 500;
const AXIS_NODE_BUDGET = 8000000;
const PER_PREFIX_CAP = 150000;
const MAX_P2_DEPTH = 20;

function isOppositeFace(a, b) {
  return (a === 0 && b === 3) || (a === 3 && b === 0) ||
         (a === 1 && b === 4) || (a === 4 && b === 1) ||
         (a === 2 && b === 5) || (a === 5 && b === 2);
}
// Move pruning: never the same face twice; opposite faces only in
// canonical order (the lower face number first).
function moveAllowed(m, prevFace) {
  if (prevFace < 0) return true;
  const f = FACE_OF_MOVE(m);
  if (f === prevFace) return false;
  if (isOppositeFace(f, prevFace) && f < prevFace) return false;
  return true;
}
// Merge adjacent same-face moves (mod 4 quarter turns). Only the
// phase-1/phase-2 junction can produce them, but merge the whole list.
function mergeMoves(moves) {
  const out = [];
  for (const m of moves) {
    const f = FACE_OF_MOVE(m);
    const q = (m % 3) + 1; // quarter turns: 1, 2, 3
    const top = out.length ? out[out.length - 1] : -1;
    if (top >= 0 && FACE_OF_MOVE(top) === f) {
      const tq = (top % 3) + 1;
      const sum = (tq + q) % 4;
      out.pop();
      if (sum === 1) out.push(f * 3 + 0);
      else if (sum === 2) out.push(f * 3 + 1);
      else if (sum === 3) out.push(f * 3 + 2);
    } else {
      out.push(m);
    }
  }
  return out;
}

// Phase-2 IDA*: iterative deepening on (corner, udEdge, sliceEdge) with
// the combined pruning heuristic. Returns a move list or null.
function phase2Search(cp0, ue0, se0, nodeCap, counter) {
  let bound = Math.max(PRUNE_CORNER[cp0 * SLEDGE_SIZE + se0], PRUNE_UDEDGE[ue0 * SLEDGE_SIZE + se0]);
  const path = [];
  while (bound <= MAX_P2_DEPTH) {
    const res = phase2Dfs(cp0, ue0, se0, 0, bound, -1, path, nodeCap, counter);
    if (res === true) return path.slice();
    if (res === Infinity || counter.n >= nodeCap) return null;
    bound = res;
  }
  return null;
}
function phase2Dfs(cp, ue, se, depth, bound, prevFace, path, nodeCap, counter) {
  const h = Math.max(PRUNE_CORNER[cp * SLEDGE_SIZE + se], PRUNE_UDEDGE[ue * SLEDGE_SIZE + se]);
  const f = depth + h;
  if (f > bound) return f;
  if (h === 0) return true;
  if (counter.n >= nodeCap) return Infinity;
  // Children ordered by ascending heuristic (finds short completions first).
  const children = [];
  for (let mi = 0; mi < 10; mi++) {
    const m = PHASE2_MOVES[mi];
    if (!moveAllowed(m, prevFace)) continue;
    const ncp = CORNER_MOVE[cp][mi], nue = UDEDGE_MOVE[ue][mi], nse = SLEDGE_MOVE[se][mi];
    const nh = Math.max(PRUNE_CORNER[ncp * SLEDGE_SIZE + nse], PRUNE_UDEDGE[nue * SLEDGE_SIZE + nse]);
    children.push([nh, m, ncp, nue, nse]);
  }
  children.sort((a, b) => a[0] - b[0]);
  let minNext = Infinity;
  for (const [nh, m, ncp, nue, nse] of children) {
    counter.n++;
    if (counter.n >= nodeCap) return Infinity;
    path.push(m);
    const res = phase2Dfs(ncp, nue, nse, depth + 1, bound, FACE_OF_MOVE(m), path, nodeCap, counter);
    if (res === true) return true;
    if (res < minNext) minNext = res;
    path.pop();
    if (counter.n >= nodeCap) return Infinity;
  }
  return minNext;
}

// Phase-1 prefix enumeration: depth-first search that calls onPrefix for
// every prefix reaching G1 at exactly `depth` moves, in lexicographic
// move order, stopping after MAX_PREFIXES prefixes (the cap bounds the
// search: finding the first few hundred prefixes costs far fewer nodes
// than exhausting the whole tree at depth 12-13). Returns false when the
// node budget is exhausted.
function phase1Enumerate(tw, fl, sl, depth, onPrefix, counter, budget) {
  const path = [];
  return (function dfs(tw2, fl2, sl2, d, prevFace) {
    if (counter.n >= budget) return false;
    const h = Math.max(PRUNE_TWIST[sl2 * TWIST_SIZE + tw2], PRUNE_FLIP[sl2 * FLIP_SIZE + fl2]);
    if (d + h > depth) return true;
    if (d === depth) {
      if (h === 0) return onPrefix(path.slice());
      return true;
    }
    for (let m = 0; m < 18; m++) {
      if (!moveAllowed(m, prevFace)) continue;
      counter.n++;
      if (counter.n >= budget) return false;
      path.push(m);
      const ok = dfs(TWIST_MOVE[tw2][m], FLIP_MOVE[fl2][m], SLICE_MOVE[sl2][m], d + 1, FACE_OF_MOVE(m));
      path.pop();
      if (!ok) return false;
    }
    return true;
  })(tw, fl, sl, 0, -1);
}

// Solve one axis (the cube is already conjugated for it). Multi-start
// phase 1: enumerate prefixes of increasing depth, but collect them
// first and run phase 2 on the most promising ones (smallest
// prefix-length + phase-2 heuristic) first, so the node budget is spent
// where a short total is likeliest instead of on whichever prefix the
// depth-first order happens to surface first.
function solveAxis(cube, budget) {
  const counter = { n: 0 };
  const tw0 = twistOf(cube), fl0 = flipOf(cube), sl0 = sliceOf(cube);
  let best = null;
  const h0 = Math.max(PRUNE_TWIST[sl0 * TWIST_SIZE + tw0], PRUNE_FLIP[sl0 * FLIP_SIZE + fl0]);
  for (let depth = h0; depth <= MAX_P1_DEPTH; depth++) {
    if (best && depth >= best.len) break;
    if (counter.n >= budget) break;
    const collected = [];
    let prefixCount = 0;
    const onPrefix = (prefix) => {
      prefixCount++;
      const state = applyMoves(cloneCube(cube), prefix);
      const cp = cornerPermOf(state), ue = udEdgePermOf(state), se = sliceEdgePermOf(state);
      const h2 = Math.max(PRUNE_CORNER[cp * SLEDGE_SIZE + se], PRUNE_UDEDGE[ue * SLEDGE_SIZE + se]);
      collected.push({ prefix, cp, ue, se, h2 });
      return prefixCount < MAX_PREFIXES;
    };
    const ok = phase1Enumerate(tw0, fl0, sl0, depth, onPrefix, counter, budget);
    collected.sort((a, b) => (a.prefix.length + a.h2) - (b.prefix.length + b.h2));
    for (const item of collected) {
      if (best && item.prefix.length + item.h2 >= best.len) break;
      if (counter.n >= budget) break;
      const cap = Math.min(PER_PREFIX_CAP, budget - counter.n);
      if (cap <= 0) break;
      const before = counter.n;
      const sol = phase2Search(item.cp, item.ue, item.se, before + cap, counter);
      if (sol) {
        const total = mergeMoves(item.prefix.concat(sol));
        if (!best || total.length < best.len) best = { moves: total, len: total.length };
      }
    }
    if (!ok || prefixCount >= MAX_PREFIXES) break;
  }
  return best;
}

// ------------------------------------------------------------- whole-cube axes
// Axis rotations (as vector functions) and the face map that sends a move
// in the rotated frame back to the original frame.
function faceMapOfRotation(rot) {
  const map = new Array(6);
  for (let i = 0; i < 6; i++) {
    const face = FACES[i];
    const img = rot(FACE_AXIS[face]);
    const j = FACES.split('').findIndex((fc) => {
      const a = FACE_AXIS[fc];
      return a[0] === img[0] && a[1] === img[1] && a[2] === img[2];
    });
    map[i] = j;
  }
  return map; // map[rotated face] = original face
}
const AXES = [
  { name: 'UD', rot: null, inv: null },
  { name: 'RL', rot: (v) => rotPlus90('Z', v), inv: (v) => rotMinus90('Z', v) },
  { name: 'FB', rot: (v) => rotMinus90('X', v), inv: (v) => rotPlus90('X', v) },
];
for (const axis of AXES) {
  if (axis.rot) {
    axis.perm = rotationFaceletPerm(axis.rot);
    axis.backMap = faceMapOfRotation(axis.inv);
  }
}
function solveCube(cube) {
  let best = null;
  for (const axis of AXES) {
    let rotated = cube;
    if (axis.rot) {
      rotated = faceletsToCubie(applyFaceletPerm(cubieToFacelets(cube), axis.perm));
      if (!rotated) continue;
    }
    const res = solveAxis(rotated, AXIS_NODE_BUDGET);
    if (!res) continue;
    let moves = res.moves;
    if (axis.rot) {
      moves = moves.map((m) => axis.backMap[FACE_OF_MOVE(m)] * 3 + (m % 3));
    }
    moves = mergeMoves(moves);
    if (!best || moves.length < best.length) best = moves;
  }
  return best;
}

// ---------------------------------------------------------------------- main
function main() {
  buildTables();
  const inputDir = '/input';
  const outputDir = '/output';
  const ids = readdirSync(inputDir).filter((n) => /^[a-zA-Z0-9_-]+$/.test(n)).sort();
  for (const id of ids) {
    const cubePath = join(inputDir, id, 'cube.txt');
    if (!existsSync(cubePath)) continue;
    const facelets = readFileSync(cubePath, 'utf8').trim();
    const cube = faceletsToCubie(facelets);
    if (!cube) continue;
    const solution = solveCube(cube);
    if (!solution) continue;
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), solution.map(MOVE_NAME).join(' ') + '\n');
  }
}

// ----------------------------------------------------------------- self-test
function assertEq(cond, label, failures) {
  if (!cond) { failures.push(label); console.log('FAIL: ' + label); }
}
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
function runSelfTest() {
  const failures = [];
  buildTables();
  // Move orders: every base move has order 4; R U has order 105;
  // the sexy move R U R' U' has order 6.
  for (let face = 0; face < 6; face++) {
    const c = solvedCube();
    for (let k = 0; k < 4; k++) applyMove(c, face * 3);
    assertEq(isSolved(c), 'base move order 4 face ' + FACES[face], failures);
  }
  const ru = solvedCube();
  for (let k = 0; k < 105; k++) { applyMove(ru, 1 * 3); applyMove(ru, 0); }
  assertEq(isSolved(ru), 'R U order 105', failures);
  const sexy = solvedCube();
  for (let k = 0; k < 6; k++) { applyMove(sexy, 3); applyMove(sexy, 0); applyMove(sexy, 5); applyMove(sexy, 2); }
  assertEq(isSolved(sexy), 'sexy move order 6', failures);
  // U-cycle: after U, the F top row is the old R top row.
  const uFacelets = cubieToFacelets(applyMove(solvedCube(), 0));
  const solved = cubieToFacelets(solvedCube());
  assertEq(uFacelets.slice(18, 21) === solved.slice(9, 12), 'U-cycle F top row from R', failures);
  // Cubie<->facelet round-trips on seeded random scrambles + cube laws.
  const rnd = lcg(20261206);
  for (let t = 0; t < 300; t++) {
    const c = solvedCube();
    const n = 10 + ((rnd() * 15) | 0);
    for (let k = 0; k < n; k++) applyMove(c, (rnd() * 18) | 0);
    const s = cubieToFacelets(c);
    const back = faceletsToCubie(s);
    assertEq(back !== null && cubieToFacelets(back) === s, 'round-trip ' + t, failures);
    let coSum = 0, eoSum = 0;
    for (let i = 0; i < 8; i++) coSum += c.co[i];
    for (let i = 0; i < 12; i++) eoSum += c.eo[i];
    assertEq(coSum % 3 === 0 && eoSum % 2 === 0, 'orientation sums ' + t, failures);
  }
  // Rank/unrank round-trips.
  for (let v = 0; v < 2187; v++) assertEq(twistOf({ co: coFromTwist(v) }) === v, 'twist rank ' + v, failures);
  for (let v = 0; v < 2048; v++) assertEq(flipOf({ eo: eoFromFlip(v) }) === v, 'flip rank ' + v, failures);
  for (let v = 0; v < 495; v++) assertEq(sliceRankOfPositions(positionsFromSliceRank(v)) === v, 'slice rank ' + v, failures);
  for (let v = 0; v < 40320; v += 37) assertEq(permRank(permFromRank(v, 8)) === v, 'perm rank ' + v, failures);
  // Pruning-table consistency on samples: dist == 1 + min neighbour dist.
  const checkPrune = (table, size, neighbours, label) => {
    for (let t = 0; t < 200; t++) {
      const s = (rnd() * size) | 0;
      if (table[s] === 255) continue;
      if (table[s] === 0) continue;
      let mn = 255;
      for (const nb of neighbours(s)) mn = Math.min(mn, table[nb]);
      assertEq(table[s] === mn + 1, label + ' consistency @' + s, failures);
    }
  };
  checkPrune(PRUNE_TWIST, SLICE_SIZE * TWIST_SIZE, (s) => {
    const sl = (s / TWIST_SIZE) | 0, tw = s % TWIST_SIZE;
    const out = [];
    for (let m = 0; m < 18; m++) out.push(SLICE_MOVE[sl][m] * TWIST_SIZE + TWIST_MOVE[tw][m]);
    return out;
  }, 'prune-twist');
  checkPrune(PRUNE_CORNER, CORNER_SIZE * SLEDGE_SIZE, (s) => {
    const cp = (s / SLEDGE_SIZE) | 0, se = s % SLEDGE_SIZE;
    const out = [];
    for (let m = 0; m < 10; m++) out.push(CORNER_MOVE[cp][m] * SLEDGE_SIZE + SLEDGE_MOVE[se][m]);
    return out;
  }, 'prune-corner');
  // Axes: solve a seeded scramble through each axis and verify the
  // original cube ends solved.
  for (let t = 0; t < 5; t++) {
    const c = solvedCube();
    for (let k = 0; k < 17; k++) applyMove(c, (rnd() * 18) | 0);
    const sol = solveCube(c);
    assertEq(sol !== null, 'axis solve finds a solution ' + t, failures);
    if (sol) {
      const check = applyMoves(cloneCube(c), sol);
      assertEq(isSolved(check), 'axis solution solves cube ' + t + ' len ' + sol.length, failures);
    }
  }
  // Determinism: solving the same cube twice gives identical moves.
  const c2 = solvedCube();
  for (let k = 0; k < 17; k++) applyMove(c2, (rnd() * 18) | 0);
  const s1 = solveCube(c2);
  const s2 = solveCube(c2);
  assertEq(s1 !== null && s2 !== null && s1.join(',') === s2.join(','), 'determinism', failures);
  console.log(failures.length === 0 ? 'SELF-TEST: ALL PASS' : 'SELF-TEST: ' + failures.length + ' FAILURES');
  return failures.length === 0;
}

if (process.argv.includes('--self-test')) {
  const ok = runSelfTest();
  process.exit(ok ? 0 : 1);
} else {
  main();
}
