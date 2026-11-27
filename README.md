# diff-speed-01-run-20261126-v2

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/yiw8551/diff-speed-01-run-20261126-v2/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/yiw8551/diff-speed-01-run-20261126-v2/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

A fast drop-in for makefun-diff 1.0.0: for each case's `{ old, new }` texts,
`solve.js` returns exactly the patch makefun-diff returns, as one JSON string.
`main.ts` reads every case from `/input/cases.json` and writes
`/output/answers.json`.

How it is faster: the reference's cost is Myers's greedy search, quadratic
in the edit distance D (about 3,800 on the practice set, so about 14 million
diagonal steps per case). This version runs that same search inside a band
of diagonals around the chord from (0, 0) to (D, n - m): the greedy path
barely wanders (its furthest deviation from the chord is 121 diagonals over
120 generated cases measured), so a half-width of 200 keeps the exact path
while cutting the steps roughly tenfold. D itself is estimated from a
multiset lower bound (1.72x, within 5% on every case measured). If the
banded search ever fails, the exact full search runs instead, so a wrong
band costs time, never the answer. Lines are interned to integer ids once
through a small open-addressing hash table, and the V history is one flat
typed array, so the hot loop allocates nothing. `main.ts` also caps V8's
optimizer at Maglev (`--max-opt=2`): for a fresh one-shot process the
TurboFan tier's compile cost exceeds what its faster code saves.

On the practice set this runs the four cases in about 85 ms warmed
(about 20 ms per case), against about 365 ms for the v1 entry and about
1,280 ms for the house baseline measured beside it on the same machine;
byte-identical answers on all four practice cases, on 120 generated cases,
and on a hand-built edge-case set (empty texts, missing final newlines,
CRLF, repeated lines, swapped and moved blocks).

Run locally with the kit's practice set:

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=<out> node main.ts
```
