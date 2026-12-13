# Disconnecting does not forfeit a Game

> **Partly superseded by [ADR-0008](./0008-every-game-is-played-on-a-clock.md).** The
> headline still holds — no **Game** is lost by closing a tab. What no longer holds is
> the reasoning below about there being no clocks: there are now, so a **Player** who
> disconnects on their own **Turn** does lose, on **Timeout**, once their **Clock** empties.

A **Player** who closes their tab mid-**Game** loses nothing. The **Game** stays in progress indefinitely, their **Opponent** is shown that they are offline, and reconnecting resyncs the board from the **Move** log. **Resignation** is the only way a **Player** leaves a **Game** early.

This is deliberate, not a missing feature. There are no clocks in this version, so there is no elapsed-time budget for a forfeit to draw down — any disconnect timeout would be a chess clock wearing a disguise, and a slow one would punish a dropped connection as though it were a concession.

## Consequences

~~A **Game** whose **Players** both walk away stays in progress forever. Acceptable while no **Game** has a deadline; revisit together with time control, not before.~~

Revisited, as that line asked: every **Game** now has a deadline, and one whose **Players** both walk away ends on **Timeout** within thirty minutes. The **Opponent**-is-offline banner is still only a banner, but it now sits above a **Clock** that is running.
