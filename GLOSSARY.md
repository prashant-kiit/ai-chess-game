# ai-chess-game

Two **Users**, each with an account, play a single game of chess against each other in real time. One invites the other; both see the same board. Either side may be a person or a **Bot**, and nothing in this model distinguishes them.

## Naming

One name per concept, everywhere: prose, types, database columns, API fields, WebSocket message types and UI copy. The term in this file is that name, and the _Avoid_ lines are not stylistic preferences — they are names that must not appear.

**Encodings are named after the notation, not the concept.** A column holding a serialised value is named for the format it is serialised in, because the format is the thing that varies:

| Column | Holds | Why not the concept name |
| --- | --- | --- |
| `games.fen`, `moves.fen_after` | a **Position** | FEN is one of several ways to write a Position down |
| `moves.uci` | a **Move**, as the client sent it | UCI and SAN are two encodings of the same Move |
| `moves.san` | the same **Move**, for display | |
| `games.white_ms_remaining`, `games.black_ms_remaining` | a **Clock** | milliseconds is one way to write a Clock down |

Everywhere else the glossary term is the name: `status` holds a **Status**, `ply` a **Ply**, `result` a **Result**, `termination` a **Termination**. Prose always says **Position** and **Move** — never "the FEN" or "the UCI".

## Language

### Accounts

**User**:
A person with an account, identified by a unique username. A User exists whether or not they are **Online**.
_Avoid_: Account, member, profile, player

**Authenticated**:
The state of a **User** who has proved their identity to the server and holds a valid credential saying so. Independent of **Online**: being Authenticated says who a User is, never whether they can be reached.
_Avoid_: Logged in, signed in, has a session, authorised

**Online**:
The state of a **User** holding a live connection to the server over which they are **Authenticated**. An Authenticated User with no live connection is not Online.
_Avoid_: Logged in, signed in, active, available

**Bot**:
A program that plays as one **User** by driving the real UI in a browser. A Bot is not a kind of User and holds no privilege a User lacks: it logs in through the login screen, becomes **Online** by the same socket, and becomes a **Player** the same way a person does. Nothing server-side knows a Bot from anyone else.
_Avoid_: AI, engine, agent, robot, computer player, opponent — a Bot is a program driving a UI, and those words name its **Decider**, never the Bot itself.

**Part**:
Which part a **Bot** run plays when two **Bots** play each other — **Candidate** or **Baseline**. A Part says which credentials the Bot logs in with, which **Decider** it consults, and whether it sends the **Invite** or waits for one. It is a property of a run and of nothing else: no **User**, **Player** or **Game** carries a Part, and neither a server nor an **Opponent** can observe one.
_Avoid_: Role — a **Player** is already a **User**'s role within a **Game**; also side, seat, slot, mode, profile

**Candidate**:
The **Part** under examination: the **Bot** whose **Decider** the run exists to judge. It waits to be **Invited** and always **Accepts**, which is what every **Bot** did before there was a second Part.
_Avoid_: Challenger, subject, test bot, new bot, A

**Baseline**:
The **Part** the **Candidate** is measured against: the **Bot** that sends the **Invite** and never **Accepts** one. Being the Baseline says nothing about how it chooses — its **Decider** is configured independently, and may be the same one the Candidate uses.
_Avoid_: Control, reference, opponent bot, old bot, B

**Decider**:
What a **Bot** consults to choose its **Move** — an LLM reached through a **Gateway**, an **Engine**, an LLM choosing from a **Search**'s **Shortlist**, or anything later. Exactly one Decider is active for a run, and it is the only thing that chooses: a Decider never defers to another. A Decider chooses among **Moves** a chess library has shown to be legal — or among a **Shortlist** drawn from them — and is still never the authority on legality: the server is, and a **Move** the server refuses is excluded and the choice made again.
_Avoid_: inference layer, strategy, policy, brain, move selector

**Engine**:
A **Decider** that is a chess program searching the **Position** for itself. It reaches no **Gateway**, knows no model and asks nothing over a network: it is handed a Position and answers with a **Move** of its own reasoning, whether it searches the Position itself or plays the head of a **Search**'s **Shortlist**. How strong it plays is a setting of the run, and being an Engine says nothing about which **Part** consults one.
_Avoid_: AI, bot, computer, opponent, Stockfish — Stockfish is one Engine, not the concept.

**Search**:
A chess program that searches a **Position** for itself and answers with a **Shortlist**. It is not a **Decider** and never chooses: it says which **Moves** it could not separate, and something else picks one of them. Its strength is its own — it consults no **Gateway**, no model and nothing over a network — and how much it may search is always set by whoever asks, never by the Search.
_Avoid_: engine, minimax, AI, ranker, evaluator — an **Engine** chooses and a Search does not, and the thing that values a Position is a **Judge**.

**Shortlist**:
The **Moves** a **Search** could not separate: every legal **Move** it values within a fixed margin of its best, up to a fixed count. Never empty, and in a **Position** with one sound Move it holds exactly that Move. A Shortlist says which Moves are worth choosing between and never which will be played.
_Avoid_: candidates — **Candidate** is already a **Part**; also top moves, suggestions, options, multipv, principal variations.

**Evaluation**:
What a **Search** believes a **Position** is worth to the side to move, used only to order and cut its own search. An Evaluation never leaves the Search and never scores anything — that is the whole of what separates it from a **Judge**, whose number scores an **Assessment** and is never consulted inside a **Decider**. Whether it is written by hand or learned is the Search's own business and not a setting of the run.
_Avoid_: eval, score, heuristic, cost function, evaluator, net — a **Cost** is what a **Judge**'s numbers produce and not what an Evaluation is, and *net* names one way of computing an Evaluation rather than the concept.

**Ratified**:
What a **Move** is when the LLM would not name a **Shortlisted** Move and the head of the **Shortlist** was played instead. It is not one **Decider** deferring to another — the **Search** has no opinion to defer to, it only cut the list — but it is close enough to it that the rate is reported in every **Assessment** rather than merely logged: a run whose LLM ratified half its Moves is mostly a **Search** playing, whatever its name says.
_Avoid_: fallback, default, defer, failover — nothing here falls back to a second Decider.

**Gateway**:
The one address a **Decider** asks when it consults an LLM. It speaks a single HTTP shape and decides for itself which model answers — a service on the same machine or a vendor's API, interchangeably. A **Bot** knows the Gateway's address and a model's name, and never a provider: which one answers cannot change the Bot.
_Avoid_: provider, API, backend, proxy — a provider is what may sit behind a Gateway, not the Gateway itself.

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

**Status**:
Which phase of its life a **Game** or an **Invite** is in. A Game is **In Progress** or **Finished**; an Invite is **Pending**, **Accepted**, **Rejected** or **Cancelled**. Status says where a thing is, never how it got there — that is a **Termination**.
_Avoid_: State, phase, stage, condition

**In Progress**:
A **Game** that has begun and not yet ended. Exactly one **Player** holds the **Turn**. At most one Game per **User** is In Progress, and a **Player** going offline does not change it — their **Clock** goes on spending.
_Avoid_: Active, live, ongoing, open, current

**Finished**:
A **Game** that has ended in a **Result** by a **Termination**. No further **Moves** are accepted and the board freezes.
_Avoid_: Over, complete, done, closed, archived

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

**Clock**:
The time a **Player** has left in which to make all their remaining **Moves**, spent only while they hold the **Turn**. Every **Player** starts with the same amount and a Clock never gains time.
_Avoid_: Timer, time bank, time left, budget, time control

**Ply**:
The ordinal position of a **Move** within its **Game**, counting from one. A Game's Moves form an unbroken sequence of Plies. Not the same as a chess move number, which covers two Plies — one per **Colour**.
_Avoid_: Move number, turn number, index, sequence number

### Endings

**Result**:
How a **Game** ended for its **Players**: white wins, black wins, or draw.
_Avoid_: Outcome, score, winner

**Termination**:
What produced a **Game**'s **Result** — checkmate, stalemate, **Resignation**, **Timeout**, insufficient material, or the fifty-move rule.
_Avoid_: Reason, end condition, game over

**Resignation**:
A **Player**'s deliberate act of conceding a **Game**, giving the **Result** to their **Opponent**. Always a choice, which is what distinguishes it from a **Timeout**; no Game is ever lost by disconnecting.
_Avoid_: Forfeit, quit, abandon, walkover

**Timeout**:
The **Termination** in which a **Player**'s **Clock** reached zero, giving the **Result** to their **Opponent**. Nobody claims it and nobody has to be watching: it happens the moment the Clock empties, whether or not either **Player** is **Online**.
_Avoid_: Flag, flag fall, time forfeit, expiry, loss on time, abandonment

### Measurement

**Suite**:
A fixed list of **Positions** a **Decider** is put through, the same ones every time it is named. A Suite is never edited in place: it is appended to, or replaced under a new name, so two **Assessments** naming the same Suite are known to have faced the same Positions.
_Avoid_: test set, dataset, benchmark, corpus, positions file

**Judge**:
An **Engine** consulted to say what a **Position** is worth, never to choose a **Bot**'s **Move**. That is the whole of what separates it from a **Decider**: a Judge is asked what something is worth and answers a number, and a **Game** never asks it anything. The one place a Judge's number reaches a board is an **Oracle**, which is a Decider that chooses by it and is refused outside an **Assessment** for exactly that reason — the Judge still only values, and what chooses is the Oracle. How strong it is and how deep it searches belong to the Judge and not to the run — a Judge that varied would make two Assessments incomparable, which is the one thing it exists to prevent.
_Avoid_: reference, evaluator, ground truth, scorer — *reference* is already excluded by **Baseline**, and a Judge is not one. *Oracle* is not a synonym and is its own term below: a Judge values, an Oracle chooses by those values.

**Verdict**:
What a **Judge** says one **Position** is worth, together with the best **Move** in it. A Verdict belongs to the Judge that gave it and to no other — two Judges are two Verdicts about the same Position — so one is only ever reused where the Judge is known to be the same.
_Avoid_: score, rating, opinion, evaluation, judgement — an **Evaluation** is what a **Search** believes and never leaves it, and a **Cost** is what two Verdicts produce.

**Cost**:
How much worse a chosen **Move** left a **Position** than the best **Move** would have, as a **Judge** values both from the chooser's own **Colour**. The best Move costs nothing and no Cost is negative. Centipawns are how a Cost is written down, never what it is — `cp` for one Cost and `acpl` for a mean, named after the unit the way `fen` and `uci` are named after their notations.
_Avoid_: loss, error, regret, delta, eval drop, centipawn loss — the last names the encoding, not the concept.

**Reply**:
What a **Decider** answered when it was asked, before anything is known about it. A Reply is not a **Move** and may never become one — only an offered, legal action is a Move — so a Reply is the one thing in this model that is allowed to be wrong. Every Reply is either a **Move** or **Unusable**, and a **Cost** exists only for the first kind.
_Avoid_: answer, response, output, prediction, completion, guess

**Unusable**:
A **Reply** that named no **Move** the **Decider** was offered. It is never reported as one number, because it is always one of two things that mean opposite things about a Decider: **Malformed**, which is a Decider that did not answer the question, or **Illegal**, which is a Decider that answered it and got the chess wrong. A rate over an **Assessment** counts Unusable Replies against every **Position** in the **Suite** and never against only the ones that produced a Move: a Reply that was not a Move is something the Decider did, not a Position that went missing.
_Avoid_: invalid, bad reply, failure, error, miss — a Decider that did not answer at all has not produced a Reply and so cannot produce an Unusable one.

**Malformed**:
An **Unusable** **Reply** that named no **Move** at all — nothing a Move could be read out of, or a Move written in a notation that was never put in front of the **Decider**. A Malformed Reply says the Decider did not answer the question it was asked, and says nothing whatever about its chess.
_Avoid_: unparseable, syntax error, bad JSON, garbage — JSON is one shape a Reply may arrive in and not what the concept is about.

**Illegal**:
An **Unusable** **Reply** that named a **Move** cleanly, in the notation it was asked for, and named one that was never offered. The **Decider** answered the question and got the chess wrong. It is the one failure an **Engine** cannot have — a program generating its own Moves generates only legal ones — which is why it is reported in every **Assessment** rather than merely logged: a Decider's Illegal rate is a measurement no engine has an equivalent of.
_Avoid_: invalid move, hallucination, blunder — an expensive **Move** is still a Move and this is not one.

**Oracle**:
A **Decider** that plays the **Shortlisted** **Move** the **Judge** values best — a ceiling, and not a player. It chooses, which is what makes it a Decider, and it chooses by consulting the very thing that scores the **Assessment**, which is why its `acpl` is never a claim about how strongly anything plays and why it is refused outside an Assessment. What it is *for* is that number: the **Cost** a Decider choosing from the same Shortlist would have paid had it always chosen right. So the distance from a real Decider's `acpl` down to an Oracle's is everything any chooser could still win, and the distance from an Oracle's down to zero is what no chooser can reach, because the **Search** never offered it.
_Avoid_: ground truth, upper bound, perfect play, cheating decider, best case — an Oracle is bounded by the Shortlist it was given, so it is not perfect play and not an upper bound on chess. Also avoid calling an Oracle's number *the* ceiling without saying whose: it is the ceiling of one Search's Shortlist and moves whenever the Search does.

**Assessment**:
One pass of one **Decider** over one **Suite**, together with everything needed to know what was measured: which Suite, which **Judge**, and how the Decider was configured. An Assessment says how well a Decider chose and never how a **Game** ended — it contains no Games, no **Players** and no **Results**.
_Avoid_: evaluation, eval, run, benchmark, score, report card — a *run* is already a **Bot** process, and a *score* is excluded by **Result**.

**Shard**:
A slice of a **Suite**, taken by one process so that several may work through the Suite at once. Shards are a property of how an **Assessment** was produced and not of what it measured: they are never compared with each other, and an Assessment is one Assessment however many Shards made it. More than one Shard means the Assessment measures no latency, because the processes compete.
_Avoid_: split, chunk, batch, partition, worker, slice, job
