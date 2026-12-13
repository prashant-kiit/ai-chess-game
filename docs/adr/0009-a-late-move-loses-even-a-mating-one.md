# A late Move loses, even a mating one

A **Move** is checked against the mover's **Clock** before it is checked for
legality, and before whose **Turn** it is. If the Clock has already emptied by
the time the frame arrives, the **Move** is refused, nothing is appended to the
log, and the **Game** ends by **Timeout**. A **Move** that would have been
checkmate is refused on the same terms as any other.

This is the ordering that makes a deadline a deadline. The alternative — accept
a **Move** that is a few hundred milliseconds late, since the timer had not got
round to firing yet — means the time at which a **Player** actually loses depends
on how promptly an `asyncio` task woke up, and two **Games** in the same position
would end differently. Checking first makes the **Clock** the thing that decides
and the timer merely the thing that announces it.

## Consequences

A **Player** can watch their **Move** be rejected and the **Game** be lost in the
same breath, and the board will not show the **Move** they thought they had made.
The refusal carries the server's authoritative **Position** like every other
`game:*` refusal, so the client reverts to a board with the **Move** absent and
then receives `game:ended`.

There is a sliver of latency in which a **Move** sent in good time arrives late,
and it counts against the sender. Deliberate: the alternative is trusting a
client's idea of when it pressed the button, and ADR-0002 does not trust a
client about anything else either.
