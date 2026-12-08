# Moves are an append-only log; the stored Position is a cache

A **Game**'s **Moves** are stored as an append-only sequence, one row per **Ply**, unique on `(game_id, ply)`. That sequence is the source of truth for the **Game**: any **Position** in it can be reproduced by replaying from the start. The **Game** also carries its current **Position** as a denormalised column, which is a cache — loading a board is one read instead of a replay.

The `(game_id, ply)` uniqueness constraint does double duty as an optimistic concurrency check. A client sends the **Ply** it believes it is writing, and the database rejects it if that **Ply** already exists, which covers double submissions, stale clients and out-of-**Turn** **Moves** with one constraint rather than three checks.

## Considered Options

- **Store only the current Position, overwritten each Move**: smaller, but a reconnecting **Player** cannot be resynced from history, there is no natural idempotency key for a retried **Move**, and the **Game** has no record of how it was played.

## Consequences

The cached **Position** can in principle disagree with the log. The log wins, and it can always be rebuilt from it.
