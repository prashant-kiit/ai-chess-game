# Postgres instead of DuckDB

The project was originally specified with DuckDB as its own container alongside the backend and frontend. DuckDB is an embedded library with no client/server wire protocol, so a DuckDB container has nothing to listen on, and it permits only one writing process at a time. We store **Users**, **Invites**, **Games** and **Moves** in Postgres instead, reached over the network by the backend, keeping the intended three-container shape.

## Considered Options

- **DuckDB in its own container**: not possible as specified. There is no server to connect to.
- **DuckDB embedded in the backend, file on a shared volume**: works only while exactly one process writes. Mounting the file into a second container risks lock failures and corruption.
- **A hand-written HTTP wrapper around DuckDB**: rebuilding a database server to avoid using one.
- **Postgres**: chosen. Our writes are small transactional rows — one per **Move**, one per **Invite** — which is the workload Postgres is built for and the opposite of DuckDB's columnar analytics design.

## Consequences

If analytics over finished **Games** are ever wanted, DuckDB is a good fit as a read-only sidecar over exported data. It must not return to the write path.
