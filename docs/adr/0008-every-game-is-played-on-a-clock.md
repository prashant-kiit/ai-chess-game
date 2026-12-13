# Every Game is played on a Clock, and the Clock does not stop for a disconnect

Each **Player** gets a **Clock** — thirty minutes by default, `APP_GAME_MINUTES` —
which is spent only while they hold the **Turn**. When a Clock reaches zero the
**Game** ends by **Timeout** and the **Result** goes to the **Opponent**. The server
is the sole timekeeper, as it is the sole authority on every other rule
([ADR-0002](./0002-server-authoritative-chess-rules.md)): a browser's countdown is
decoration, and a **Move** that arrives late is late whatever the client's own
display said.

Nothing pauses a Clock. Not an **Opponent** who is offline, not a **Player** who
closed their tab, not a restarted server. A **Player** who walks away on their own
**Turn** loses thirty minutes later, which is the thing
[ADR-0007](./0007-disconnecting-does-not-forfeit-a-game.md) explicitly refused:
it argued that a disconnect timeout would be "a chess clock wearing a disguise".
That argument expires here, because the clock is no longer in disguise. The
**Game** does not end *because* a **Player** disconnected — it ends because their
time ran out, exactly as it would have with the tab open and the **Player**
staring at the board.

## Considered Options

- **A wall clock over the whole Game** rather than one per **Player**: thirty
  minutes from the first **Move**, whosever **Turn** it is. Simpler to compute, and
  wrong — a **Player** would lose time while their **Opponent** thought, which is not
  what anybody means by a thirty-minute game.
- **Pausing a Clock while its owner is offline**: kind to a dropped connection,
  and it hands every losing **Player** a way to stop the **Game** forever by pulling
  out their network cable. A paused Clock makes disconnecting a move.
- **A claim, as FIDE requires**: a **Player** whose **Opponent** has run out presses
  a button to win. Faithful, and it strands the **Game** whose winner also went
  offline — the case this ADR exists to close.
- **A draw when the Player with time left cannot mate** (FIDE 6.9, lone king):
  dropped. The **Timeout** always gives the **Result** to the **Opponent**. The rules
  service already knows insufficient material, so this is affordable, but it
  buys a rare correction in exchange for a rule nobody reading the code would
  guess was there.

## Consequences

A **Bot** is not exempt — nothing server-side knows a Bot from anyone else, and
one whose **Decider** takes thirty seconds a **Move** will lose on time in a long
**Game**. That is a true fact about that **Decider** and the honest result.

The server has to notice a Clock emptying while nobody is doing anything, which
is the only part of this that is not arithmetic. It costs a background timer per
**Game** in progress, armed by the `ws/` layer and cancelled or re-armed on every
**Move**. The timers live in one process — fine, because
[ADR-0005](./0005-in-process-connection-registry-caps-one-worker.md) already caps
the backend at one worker for the same reason, and the same ADR's warning about
replicas now covers clocks as well as sockets.

Timers die with the process. A **Game** whose **Players** are both away across a
restart therefore outlives its Clock until one of them comes back, at which point
the lazy check ends it. Narrower than the forever of ADR-0007, and closed
completely only by a startup sweep that re-arms every **Game** in progress.
