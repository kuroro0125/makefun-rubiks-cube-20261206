[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/kuroro0125/makefun-rubiks-cube-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/kuroro0125/makefun-rubiks-cube-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

# Rubik's Cube solver — Kociemba two-phase, multi-start, 3 axes

A solver for the `rubiks-cube-solver-01-run-20261206` make.fun bounty.
It reads one scrambled 3×3×3 cube per instance (`/input/<id>/cube.txt`,
a 54-letter facelet string in Kociemba order U R F D L B) and writes a
short solving move sequence (`/output/<id>/solution.txt`, half-turn
metric: U, U2 and U' each count as one move).

## How it works

Everything is built from scratch at startup — no lookup tables are
shipped, so the repository stays small (about 30 KB) and every run is
fully deterministic:

1. **Cube model.** The six face turns are probed from a small 3D
   facelet model (each facelet has a position and an outward normal;
   a clockwise turn as seen from outside is a −90° rotation about
   that face's outward axis). All 18 moves are composed from the six
   base turns, so the move tables are derived, never copied.
2. **Coordinates.** Phase 1 uses twist (3⁷), flip (2¹¹) and the
   UD-slice (C(12,4)); phase 2 uses corner permutation (8!), UD-edge
   permutation (8!) and slice-edge permutation (4!). Move tables for
   all six coordinates are built by applying moves to unranked
   coordinates.
3. **Pruning tables.** Four breadth-first-search tables — twist×slice,
   flip×slice, corner×slice-edge, UD-edge×slice-edge — give exact
   distances in their projections and drive both searches.
4. **Search.** Kociemba two-phase with a multi-start phase 1: prefixes
   of increasing depth (up to 13) are enumerated, collected, ranked by
   prefix length + phase-2 heuristic, and each promising prefix is
   completed by an optimal phase-2 IDA* (combined heuristic, children
   ordered by ascending heuristic). The whole search runs on three
   conjugated axes (UD, RL, FB — the cube is rotated so each axis
   becomes the "up" axis, solved, and the moves mapped back), and the
   shortest total wins. Adjacent same-face moves at the phase-1/2
   junction are merged.
5. **Determinism.** Every budget is a node count, never wall-clock
   time. No clock, environment, or randomness is read, so two runs of
   the same input write byte-identical outputs.

## Results (practice set)

- Practice score: **625,505** / 1,000,000 (all 10 instances solved,
  passed), mean solution length **20.7** moves.
- House baseline (make.fun's own two-phase 1.0.0) on the same set:
  **585,405** — this entry beats it by about 40,000 points.
- Slowest full-set run: about 13 s of the 60 s wall budget.

## Running it

```
node main.ts            # reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
node main.ts --self-test  # built-in test suite (move orders, U-cycle,
                          # cubie/facelet round-trips, rank/unrank,
                          # pruning-table consistency, axis solves,
                          # determinism)
```

## Licence

MIT — see `LICENSE`.
