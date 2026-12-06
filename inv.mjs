// The inverse cube (written in-session for this entry).
//
// If a move sequence M solves the inverse cube C^-1, then the inverted
// sequence M^-1 (reversed order, each quarter turn flipped) solves C, with
// the same length. The two-phase search on C^-1 is a genuinely different
// search from the one on C — a different phase-1 depth profile — so it finds
// short solutions the forward search misses within the same node budget.
// Every candidate is replayed on the original cube before it is accepted.
import { Cube } from './cube.mjs';

/** The inverse of cube c as a Cube object. */
export function invertCube(c) {
  const inv = new Cube();
  for (let i = 0; i < 8; i++) {
    const j = c.cp[i]; // cubie j sits at position i with twist co[i]
    inv.cp[j] = i;
    inv.co[j] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const j = c.ep[i];
    inv.ep[j] = i;
    inv.eo[j] = c.eo[i]; // an edge flip is its own inverse mod 2
  }
  return inv;
}

/** Invert a move list: reverse the order, invert each move (quarter <-> counter-quarter, half stays). */
export function invertMoves(moves) {
  const out = new Array(moves.length);
  for (let k = moves.length - 1, w = 0; k >= 0; k--, w++) {
    const m = moves[k];
    const power = m % 3;
    out[w] = ((m / 3) | 0) * 3 + (power === 1 ? 1 : 2 - power);
  }
  return out;
}
