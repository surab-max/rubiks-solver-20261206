// rubiks-solver-20261206 — a Rubik's Cube solver for make.fun's
// rubiks-cube-solver-01-run-20261206 ($150 escrowed, top 50 paid, free entry).
//
// How it beats the house baseline (two-phase 1.0.0: 585,405 on this run's
// practice set, 20-22 moves per cube in ~2s): the baseline takes the FIRST
// solution of at most 22 moves and stops, leaving ~58s of the 60s wall
// unused. This solver spends a fixed, node-counted work budget searching
// for SHORTER solutions — all its own work in this session, on top of the
// kit's shipped two-phase search (twophase.mjs, cube.mjs; see NOTICE for the
// cubejs attribution):
//
//   A. Identity deepen: the baseline's first solution (20-22 moves) is
//      improved by re-searching the identity orientation with a large node
//      budget, capped at one move shorter than the best so far, so the
//      search spends its nodes only on strictly shorter solutions.
//   B. Inverse probe: the inverse cube (inv.mjs) is probed in all 24
//      orientations with a small budget — some cubes have an easy inverse
//      (a 16-move solution surfaced at 300k nodes on the practice set), and
//      the probe is cheap enough to run everywhere.
//   C. Inverse deepen: for cubes still at 19+ moves, the inverse cube's
//      identity orientation is deepened the same way — solving C^-1 and
//      inverting the moves solves C, and the search on C^-1 has a different
//      phase-1 depth profile, so it finds short solutions the forward
//      search misses at the same budget.
//   D. Orientation probe: cubes still at 20 moves are probed in a spread
//      of forward orientations (rot.mjs) with a medium budget, capped at
//      19 moves.
//   E. Leftover pass: any global budget left after every cube's first passes
//      goes to deepening the best orientation of the longest cubes.
//
// The passes run round-robin over all cubes (every cube's deepen before
// anyone's probe, and so on), so the global budget is shared fairly instead
// of starving the last cubes.
//
// Every candidate solution is verified in-process (replayed on the cube)
// before it is accepted, so only solutions proven to solve their cube are
// ever written. A tiny same-face simplifier runs as a safety net on every
// accepted sequence (it can only shorten it).
//
// Determinism and the wall: the program never reads the wall clock, the
// environment (beyond the input/output directories the rules name) or any
// randomness. Every search is cut off by a fixed NODE count, never by time,
// so two runs write the same bytes. A single global node cap bounds the
// whole run's work (~500M nodes, ~22s on this VM including table setup),
// well inside the 60s wall even on a materially slower grader CPU — the
// previous run's entry was rejected at the final phase on a grader timeout,
// so runtime margin is treated as a first-class requirement here.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cube, moveName } from './cube.mjs';
import { initTables, solve } from './twophase.mjs';
import { allRotations, rotateFacelets, unrotateMoves } from './rot.mjs';
import { invertCube, invertMoves } from './inv.mjs';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Fixed work budgets, counted in search nodes — never the clock.
const GLOBAL_NODES = 500_000_000; // cap on all search nodes in the whole run
const DEEPEN1_NODES = 20_000_000; // identity deepen per cube (pass A)
const INV_PROBE_NODES = 300_000;  // per orientation in the inverse probe (pass B)
const INV_PROBE_MAXLEN = 20;      // inverse probe accepts up to 20 moves
const INV_DEEPEN_NODES = 10_000_000; // inverse identity deepen (pass C)
const PROBE_NODES = 3_000_000;    // per orientation in the forward probe (pass D)
const PROBE_MAXLEN = 19;          // forward probe only accepts 19 moves or shorter
const LEFTOVER_CHUNK = 10_000_000;   // one deepen in the leftover pass
const FALLBACK_LEN = 22;          // the guaranteed first-solution fallback
const SKIP_DEEPEN_AT = 17;        // skip a deepen when already this short
const PROBE_FROM_LEN = 20;        // probe orientations when still this long
const INVERSE_FROM_LEN = 19;      // run the inverse search when still this long
const INV_PROBE_FROM_LEN = 18;    // probe the inverse cube when still this long
// Probe orientations: a spread over all three axes (up-face, spin pairs).
// Indices into allRotations(): up U/D/R/L/F/B with two spins each.
const PROBE_ROTS = [0, 3, 5, 9, 13, 15, 17, 21];

const ROTS = allRotations();
const DIAG = false; // stderr stage log for local tuning; set false for the final build

// Remaining global node budget; every solve() call draws from it.
const budget = { left: GLOBAL_NODES };
function take(n) {
  return Math.min(n, Math.max(0, budget.left));
}
function charge(spent) {
  budget.left -= spent;
}

function verified(cube, moves) {
  if (moves === null) return null;
  return cube.clone().apply(moves).isSolved() ? moves : null;
}

/** Merge consecutive same-face turns (U U -> U2, U U U -> U', ...). Only shortens. */
function simplify(moves) {
  const out = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    const power = m % 3;
    const top = out.length - 1;
    if (top >= 0 && ((out[top] / 3) | 0) === face) {
      // power p means p+1 quarter turns (0->1, 1->2, 2->3); sum of turns mod 4:
      const turns = (((out[top] % 3) + 1) + (power + 1)) % 4;
      out.pop();
      if (turns === 1) out.push(face * 3);
      else if (turns === 2) out.push(face * 3 + 1);
      else if (turns === 3) out.push(face * 3 + 2);
    } else {
      out.push(m);
    }
  }
  return out;
}

/**
 * Solve one rotated view of a cube: run the two-phase search on the rotated
 * facelets, map the moves back to the original cube, verify by replay.
 * Returns { moves, spent } with moves null when the search found nothing.
 */
function solveView(cube, facelets, rot, maxLength, nodes) {
  const rc = Cube.fromFacelets(rotateFacelets(facelets, rot));
  if (rc === null) return { moves: null, spent: 0 };
  const { moves, nodes: spent } = solve(rc, { maxLength, nodes });
  charge(spent);
  if (moves === null) return { moves: null, spent };
  const back = simplify(unrotateMoves(moves, rot));
  return { moves: verified(cube, back), spent };
}

/** Per-cube state shared by the passes. */
function newState(id, facelets) {
  const cube = Cube.fromFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  return { id, facelets, cube, best: null, bestRot: 0, invFacelets: null, invCube: null, invBestRot: 0 };
}

initTables();
const ids = readdirSync(I).sort();
const states = ids.map((id) => newState(id, readFileSync(join(I, id, 'cube.txt'), 'utf8').trim()));

// Pass A — every cube: guaranteed fallback, then the identity deepen.
for (const s of states) {
  const { moves, nodes: spent } = solve(s.cube, { maxLength: FALLBACK_LEN, first: true });
  charge(spent);
  s.best = verified(s.cube, moves);
  if (s.best === null) throw new Error(`no solution found for ${s.id} (not even the fallback)`);
  if (s.best.length > SKIP_DEEPEN_AT) {
    const n = take(DEEPEN1_NODES);
    if (n > 0) {
      const r = solveView(s.cube, s.facelets, ROTS[0], s.best.length - 1, n);
      if (r.moves !== null && r.moves.length < s.best.length) s.best = r.moves;
    }
  }
  if (DIAG) console.error(`${s.id} pass A: ${s.best.length} budgetLeft ${budget.left}`);
}

// Pass B — cubes still at 18+: probe the inverse cube in all 24
// orientations with a small budget (some inverses are easy).
for (const s of states) {
  if (s.best.length < INV_PROBE_FROM_LEN) continue;
  if (s.invCube === null) {
    s.invFacelets = invertCube(s.cube).toFacelets();
    s.invCube = Cube.fromFacelets(s.invFacelets);
  }
  for (let ri = 0; ri < ROTS.length; ri++) {
    const n = take(INV_PROBE_NODES);
    if (n <= 0) break;
    const r = solveView(s.invCube, s.invFacelets, ROTS[ri], INV_PROBE_MAXLEN, n);
    if (r.moves !== null) {
      const back = verified(s.cube, invertMoves(r.moves));
      if (back !== null && back.length < s.best.length) {
        s.best = back;
        s.invBestRot = ri;
      }
    }
  }
  if (DIAG) console.error(`${s.id} pass B: ${s.best.length} invRot ${s.invBestRot} budgetLeft ${budget.left}`);
}

// Pass C — cubes still at 19+: inverse identity deepen.
for (const s of states) {
  if (s.best.length < INVERSE_FROM_LEN || s.invCube === null) continue;
  const n = take(INV_DEEPEN_NODES);
  if (n > 0) {
    const r = solveView(s.invCube, s.invFacelets, ROTS[0], s.best.length - 1, n);
    if (r.moves !== null) {
      const back = verified(s.cube, invertMoves(r.moves));
      if (back !== null && back.length < s.best.length) {
        s.best = back;
        s.invBestRot = 0;
      }
    }
  }
  if (DIAG) console.error(`${s.id} pass C: ${s.best.length} budgetLeft ${budget.left}`);
}

// Pass D — cubes still at 20+: probe a spread of forward orientations, cap 19 moves.
for (const s of states) {
  if (s.best.length < PROBE_FROM_LEN) continue;
  for (const ri of PROBE_ROTS) {
    const n = take(PROBE_NODES);
    if (n <= 0) break;
    const r = solveView(s.cube, s.facelets, ROTS[ri], PROBE_MAXLEN, n);
    if (r.moves !== null && r.moves.length < s.best.length) {
      s.best = r.moves;
      s.bestRot = ri;
    }
  }
  if (DIAG) console.error(`${s.id} pass D: ${s.best.length} rot ${s.bestRot} budgetLeft ${budget.left}`);
}

// Pass E — leftover budget: deepen the best orientation of the longest cubes.
const leftovers = [...states]
  .filter((s) => s.best.length >= INVERSE_FROM_LEN)
  .sort((a, b) => b.best.length - a.best.length);
for (const s of leftovers) {
  if (budget.left <= 0) break;
  const n = take(LEFTOVER_CHUNK);
  if (n <= 0) break;
  const r = solveView(s.cube, s.facelets, ROTS[s.bestRot], s.best.length - 1, n);
  if (r.moves !== null && r.moves.length < s.best.length) s.best = r.moves;
  if (DIAG) console.error(`${s.id} pass E: ${s.best.length} budgetLeft ${budget.left}`);
}

for (const s of states) {
  mkdirSync(join(O, s.id), { recursive: true });
  writeFileSync(join(O, s.id, 'solution.txt'), s.best.map(moveName).join(' ') + '\n');
}
