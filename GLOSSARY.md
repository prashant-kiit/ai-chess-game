# ai-chess-game

Two people, each with an account, play a single game of chess against each other in real time. One invites the other; both see the same board.

## Language

### Accounts

**User**:
A person with an account, identified by a unique username. A User exists whether or not they are **Online**.
_Avoid_: Account, member, profile, player

**Online**:
The state of a **User** holding a live authenticated connection to the server. A User with valid credentials but no live connection is not Online.
_Avoid_: Logged in, signed in, active, available

### Invites

**Invite**:
One **User**'s standing offer to play a **Game** against another **User**. An Invite is the only thing that brings a **Game** into being; while it is **Pending**, no Game exists.
_Avoid_: Challenge, request, invitation, game request

**Inviter**:
The **User** who sent an **Invite**.
_Avoid_: Challenger, host, sender

**Invitee**:
The **User** an **Invite** was sent to. Must be **Online** at the moment the **Invite** is sent.
_Avoid_: Recipient, guest, target, opponent

**Pending**:
An **Invite** that has been sent and not yet answered. Only Pending Invites are shown to an **Invitee**.
_Avoid_: Open, unanswered, new, unread

**Accepted**:
An **Invite** the **Invitee** agreed to, which creates the **Game**. An Invite can be Accepted only once.
_Avoid_: Confirmed, approved

**Rejected**:
An **Invite** the **Invitee** declined. Distinct from **Cancelled**: Rejected is always the Invitee's choice.
_Avoid_: Declined, refused, denied

**Cancelled**:
An **Invite** withdrawn without the **Invitee** answering it, either by the **Inviter** or because it was superseded when one of the two **Users** accepted a different **Invite**.
_Avoid_: Withdrawn, revoked, expired, abandoned

### Games

**Game**:
One contest of chess between exactly two **Players**, brought into being by an **Accepted** **Invite** and ending in a **Result**.
_Avoid_: Match, session, room, board

**Player**:
A **User**'s role within one **Game**, carrying a **Colour**. The same User is a different Player in every Game they play.
_Avoid_: Participant, side, competitor, user

**Opponent**:
The other **Player** in a **Game**, relative to a given Player.
_Avoid_: Enemy, rival, other player

**Colour**:
Which side of a **Game** a **Player** takes, white or black. Assigned when the **Invite** is **Accepted**; never chosen by either **User**.
_Avoid_: Side, team, piece colour

**Position**:
The complete state of a **Game**'s board at one moment, including castling rights, en passant availability and whose **Turn** it is. Written in FEN notation.
_Avoid_: Board state, layout, snapshot, state

**Turn**:
The right of exactly one **Player** to make the next **Move**.
_Avoid_: Go, round, move

**Move**:
One **Player**'s single legal action carrying a **Game** from one **Position** to the next. Only legal actions are Moves — an illegal attempt never becomes one.
_Avoid_: Play, action, step, turn

**Ply**:
The ordinal position of a **Move** within its **Game**, counting from one. A Game's Moves form an unbroken sequence of Plies. Not the same as a chess move number, which covers two Plies — one per **Colour**.
_Avoid_: Move number, turn number, index, sequence number

### Endings

**Result**:
How a **Game** ended for its **Players**: white wins, black wins, or draw.
_Avoid_: Outcome, score, winner

**Termination**:
What produced a **Game**'s **Result** — checkmate, stalemate, **Resignation**, insufficient material, or the fifty-move rule.
_Avoid_: Reason, end condition, game over

**Resignation**:
A **Player**'s deliberate act of conceding a **Game**, giving the **Result** to their **Opponent**. The only way a Player may leave a Game before a **Termination** by rule; no Game is ever lost by disconnecting or by elapsed time.
_Avoid_: Forfeit, quit, abandon, timeout, walkover
