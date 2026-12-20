# Nets

The **Evaluation**'s weights, vendored.

## `nnue_full_h512.bin`

- **From**: [BitChess / ChessAI4F](https://github.com/JasonFoster0809/ChessAI4F),
  `models/nnue_full_h512.bin`, downloaded from `main` on 2026-12-20.
- **Unmodified.** Byte for byte what upstream ships, 6,308,928 bytes. Nothing in
  this repo rewrites it — `src/nnue.ts` reads the format as published.
- **Licence**: MIT, `LICENSE.ChessAI4F` beside it. Upstream states it covers the
  weights and not only the source: "The BitChess source code and NNUE weights in
  this repository are licensed under the MIT License." That sentence is why this
  net and not another — most nets from open engines are GPLv3, and this repo is
  MIT.
- **Shape**: `LCNNUE01` — 8 King buckets (with a horizontal mirror), 512 hidden
  per perspective, 8 output buckets, `QA 255`, `QB 64`, `SCALE 400`.

**What is not verified**: the licence of the data it was trained on, which
upstream does not state, and its playing strength, which upstream does not
publish. Neither is cured by MIT on the weights. See
`.scratch/nnue-evaluation/issues/05-the-paired-comparison.md`.

A net is never edited in place, the way a **Suite** is not: a different net is a
different file under a different name, and it bumps the **Search**'s version
([ADR-0019](../../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)).
