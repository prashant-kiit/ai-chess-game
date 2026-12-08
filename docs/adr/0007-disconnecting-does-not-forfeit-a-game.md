# Disconnecting does not forfeit a Game

A **Player** who closes their tab mid-**Game** loses nothing. The **Game** stays in progress indefinitely, their **Opponent** is shown that they are offline, and reconnecting resyncs the board from the **Move** log. **Resignation** is the only way a **Player** leaves a **Game** early.

This is deliberate, not a missing feature. There are no clocks in this version, so there is no elapsed-time budget for a forfeit to draw down — any disconnect timeout would be a chess clock wearing a disguise, and a slow one would punish a dropped connection as though it were a concession.

## Consequences

A **Game** whose **Players** both walk away stays in progress forever. Acceptable while no **Game** has a deadline; revisit together with time control, not before.
