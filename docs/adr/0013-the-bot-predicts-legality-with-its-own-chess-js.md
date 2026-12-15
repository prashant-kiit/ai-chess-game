# The Bot predicts legality with its own `chess.js`

A **Bot** builds its **Decider**'s list of candidate **Moves** by running `chess.js` over the **Position**, which the app renders into the DOM as `data-fen` for it to read. It no longer discovers legal **Moves** by clicking each piece and reading the destinations the interface lights up.

This is a third copy of the rules, and it is the same role [ADR-0002](0002-server-authoritative-chess-rules.md) already gives the browser's copy: it powers a chooser, it does not adjudicate. The server remains the only authority — a **Move** it refuses is excluded for that **Turn** and the **Decider** is asked again. The lit destinations the Bot used to read were themselves `chess.js` output laundered through the DOM, so this reads the same answer from the same library instead of through the interface.

## Considered Options

- **Keep reading the lit destinations**: no new dependency, and the interface stays the **Bot**'s only input. But a **Decider** that is handed every legal **Move** in one question must first probe every own piece — up to sixteen click, repaint, read, unclick cycles per **Turn** — and the interface can never show the **Opponent**'s replies at all, because it only lights up a piece its **Player** can pick up.
- **Infer the Position from the rendered pieces**: `chess.js` fed the piece placement alone, without `data-fen`. Rejected as worse than the lit destinations rather than better: castling rights and the en passant square are not rendered, so the generated **Moves** would silently omit en passant captures and invent castling after a king had moved.

## Consequences

- `bot/package.json` and `frontend/package.json` must pin the **same** `chess.js`. A **Bot** on a newer one is the only way its prediction and the server's ruling can realistically diverge.
- The **Opponent**'s **Moves** are generated from the **Position** with the **Opponent** to move, which is an illegal **Position** while the **Bot** is in check. They are reported as unknown in that case rather than as an empty list.
