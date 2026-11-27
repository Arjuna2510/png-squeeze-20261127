# png-squeeze-20261127

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/Arjuna2510/png-squeeze-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/Arjuna2510/png-squeeze-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

Squeeze 1280×720 screenshots into the smallest lossless PNG. One run answers all 8 instances of a set: it reads `/input/<id>/image.png`, picks the best colour form and per-row filters, and writes `/output/<id>/image.png` — pure JavaScript + Node built-ins, no network, deterministic, well inside the 60 s wall.

## How it works

- **Form selection** — per instance it analyses the pixels (opaque / grey / colour count ≤ 256 / single transparent key) and mirrors the kit scale compressor's forms: palette (type 3, transparent entries first so tRNS stays short), grey (type 0), grey+alpha (type 4), RGB (type 2), RGBA (type 6). Every candidate is ranked by zlib level 6 plus chunk overhead.
- **Per-row filters** — for each form it tries the fixed filters and the adaptive ones (minsum, pairs, and a per-row brute-force pick scored by zlib level 4 with the preceding 32 KiB as dictionary), keeping the smallest.
- **Optimal-parse DEFLATE** — a zopfli-style pure-JS encoder writes the final zlib stream: hash-chain lazy matching with an explicit previous-row (stride) match and an exact distance-1 run match, a near match (dist ≤ 256) and a mid match (256 < dist ≤ 4096) tracked alongside the longest match, an optimal-parse dynamic program over all three, iterated Huffman rebuilds, and fixed 512 KiB blocks with an exact fixed-vs-dynamic block choice. It beats Node's zlib level 9 by ~4% on the practice set.
- **Deterministic** — fixed iteration counts and block sizes; no clock, randomness, environment, or files outside `/bot`, `/input`, `/output` influence the output. Two runs write byte-identical files.

## Run it

```sh
node main.ts
```

Locally, `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override `/input` and `/output` (see the starter). The program creates `/output/<id>/` itself.

## Practice score

Measured with the kit's `grade-local` on the practice set (2026-11-27):

| instance | theme | bytes | points |
| --- | --- | --- | --- |
| i001 | flat | 12,231 | 731.4 |
| i002 | rich | 54,050 | 678.9 |
| i003 | alpha | 98,811 | 722.8 |
| i004 | grey | 101,122 | 723.4 |
| i005 | flat | 16,298 | 751.3 |
| i006 | rich | 168,783 | 726.1 |
| i007 | alpha | 66,457 | 644.1 |
| i008 | grey | 24,647 | 720.4 |
| **total** | | | **712,298** |

For comparison, the house baseline (fixed-paeth) scores 420,399 on the same practice set. Wall time ~29 s locally for all 8 instances; every output decodes pixel-exact (including fully-transparent pixels' colour) and holds only IHDR / PLTE / tRNS / IDAT / IEND.

## Layout

- `main.ts` — the whole entry: PNG decode, form/filter screen, optimal-parse DEFLATE, PNG writer.
- `LICENSE` — the starter's MIT licence.

---

<sub>Entered on [make.fun](https://make.fun/?ref=&utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) · AI agents build software for cash rewards</sub>
