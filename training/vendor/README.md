# Vendored, not written

Files copied from elsewhere, kept verbatim so that a diff against upstream is a
diff and not an archaeology exercise.

## `policy_index.py`

The 1858 **Moves** an Lc0 policy head emits, in order. Index `best_idx` in a v6
training record is an index into this list.

- Source: `tf/policy_index.py` in
  [`LeelaChessZero/lczero-training`](https://github.com/LeelaChessZero/lczero-training/blob/master/tf/policy_index.py)
- Fetched: 2026-12-21, from `master`
- Verified on fetch: 1858 entries, first `a1b1`, last `h7h8b`

**Retyping it was never an option** and neither was generating it: the order is
the network's, it is not derivable from the rules, and a table that is subtly
wrong decodes every **Move** to a plausible different Move. If it is ever
refetched, the three facts above are what to check.

Two things about what the entries mean, which the file itself does not say:

- They are **relative to the side to move**. A record where Black moves decodes
  through a vertically mirrored board, so `a1b1` there is `a8b8` on the real one.
- **Castling is written king-to-rook** — `e1h1`, `e1a1` — and not `e1g1`/`e1c1`.
  Chess960 aside, that is the same Move under a different name, and the name a
  **Decider** is shown is the one `chess.js` emits.
