# Rubik's Cube solver — make.fun `rubiks-cube-solver-01-run-20261206`

Solves 10 scrambled 3x3x3 cubes in one run (max 60s, 1 CPU), as short as it can
in the half-turn metric. Built on the kit's shipped two-phase search
(`twophase.mjs`, `cube.mjs` — cubejs-derived, MIT; see `NOTICE`), plus four
improvements written for this entry in the build session:

- an identity deepen: the baseline's first solution (20–22 moves) is
  re-searched with a large fixed node budget, capped at one move shorter
  than the best so far;
- an inverse-cube probe (`inv.mjs`): all 24 orientations of the inverse
  cube at a small budget — some cubes have an easy inverse;
- an inverse deepen of the inverse cube's identity orientation;
- an orientation probe (`rot.mjs`): cubes still at 20 moves are probed in
  a spread of orientations, capped at 19 moves;
- a leftover pass that spends any remaining global budget deepening the
  best orientation of the longest cubes.

Every solution is replayed and verified in-process before it is written.
The search is cut off by fixed node counts, never by the clock, so two runs
write identical bytes. The global node cap (~500M nodes, ~25s on one CPU
including table setup) keeps the run well inside the 60s wall even on a
materially slower grader CPU.

## Run locally (practice set)

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
MAKEFUN_OUTPUT_DIR=out MAKEFUN_REFERENCE_DIR=<kit>/practice/reference \
  MAKEFUN_SCORES_DIR=scores node <kit>/program/scorer/score.ts
```

Practice-set score: **707,227** (baseline two-phase 1.0.0: 585,405), moves
19, 20, 20, 20, 19, 19, 20, 18, 19, 16, in ~25s on one CPU (two runs write
identical bytes). Fuzzed on three further sets drawn from other public drand
rounds with the kit generator: 716,866 / 694,751 / 709,396 (mean 707,004),
worst single cube 21 moves.

## Files

- `main.ts` — the entry: reads `/input/<id>/cube.txt`, writes
  `/output/<id>/solution.txt`.
- `cube.mjs`, `twophase.mjs` — the kit's two-phase solver (MIT, see `NOTICE`).
- `rot.mjs` — all 24 whole-cube reorientations.
- `inv.mjs` — the inverse cube, for the inverse search.
- `LICENSE` — MIT. `NOTICE` — cubejs attribution for the shipped solver.
