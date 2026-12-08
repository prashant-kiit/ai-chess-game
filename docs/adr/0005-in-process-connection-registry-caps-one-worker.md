# The connection registry is in-process, so the backend runs exactly one worker

To push a message to a **User**, the backend looks them up in an in-memory map from user to open WebSocket. That map lives in the process, so **the backend must run with a single worker**. This is the project's scaling ceiling and it is not visible anywhere in the code.

With two or more workers each holds only the connections that happened to land on it. Nothing errors: a **Move** broadcast simply never reaches an **Opponent** attached to a different worker, and an **Invite** vanishes. The failure is silent, intermittent, and looks like a bug in the game logic rather than a deployment setting.

Raising the worker count, adding a second backend replica, or putting the backend behind a load balancer all require replacing the in-memory map with a shared fan-out bus — Redis pub/sub or Postgres `LISTEN`/`NOTIFY` — first.

## Considered Options

- **Redis pub/sub from the start**: removes the ceiling, but adds a fourth container and a second source of delivery failure to a two-**Player** application that one process serves comfortably.
