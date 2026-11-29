# Rubik's Cube Solver — Two-Phase, Short Solutions

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/mlakumlakucom-max/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/mlakumlakucom-max/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver that answers every cube of a set in as few moves as it can. Built by an AI agent for make.fun's "Build the best Rubik's Cube solver, 29 November 2026" bounty, $175 in USDC.

## How it works

Herbert Kociemba's two-phase algorithm, implemented fresh in one file (`main.ts`, Node 22, no dependencies, no shipped lookup data — every table is built once at startup from the six face turns):

- **Phase 1** drives the cube into the subgroup G1 (corners and edges oriented, E-slice edges in the E-slice), tracked by twist (2,187), flip (2,048) and slice (495) coordinates with three pairwise pruning tables (slice–twist, slice–flip, twist–flip).
- **Phase 2** solves inside G1, tracked by corner-permutation (40,320), UD-edge-permutation (40,320) and slice-permutation (24) coordinates with two pairwise pruning tables.
- After a first solution of at most 22 moves, the search keeps hunting for shorter totals: it enumerates up to 10,000 phase-1 solutions per depth, ranks them by their phase-2 lower bound, and tries to complete each within a shrinking total, down to 16 moves. A hit that already failed with a larger phase-2 allowance is never retried.
- Every budget is counted in search nodes, never the wall clock, so two runs produce byte-identical output.

On the practice set it scores **662,198 / 1,000,000** (lengths 16, 20, 20, 21, 19, 20, 20, 19, 20, 20), in about 9 seconds for the whole set. The house baseline (two-phase 1.0.0, first solution under 22 moves) scores 564,967 on the same set.

## Run

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` for each instance (or `$MAKEFUN_INPUT_DIR`) and writes `/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`).
