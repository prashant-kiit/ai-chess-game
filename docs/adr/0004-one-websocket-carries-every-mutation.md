# One WebSocket per User carries every mutation

Each **Online** **User** holds a single authenticated WebSocket, and every state change travels over it — sending, accepting and rejecting an **Invite**, playing a **Move**, resigning. HTTP keeps only what the socket cannot do: registration, login, and the reads that rehydrate the interface after a page refresh.

Three things must reach a user unprompted — an **Invite** arriving, an **Invite** being answered, an **Opponent** playing a **Move** — so a push channel is required regardless. Given one exists, routing writes through it too means a **Move** and its broadcast to both **Players** share a single code path, instead of a POST handler that then has to find and notify the other socket.

A reader looking for `POST /api/moves` or `POST /api/invites` will not find them. That is deliberate.

## Considered Options

- **REST for writes plus Server-Sent Events for pushes**: SSE is one-directional, so writes still need a second mechanism; two transports to keep in step instead of one.
- **REST plus polling**: **Invites** land seconds late and the board lags behind the **Opponent**.

## Consequences

Authentication happens in the socket's first frame, not in a query string. Browsers cannot set an `Authorization` header when opening a WebSocket, and a `?token=` query parameter is written into access and proxy logs. The server closes a connection that has not authenticated within five seconds.
