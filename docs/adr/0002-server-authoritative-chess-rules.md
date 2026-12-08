# The server is the only authority on chess rules

Every **Move** is validated by the backend against its own copy of the **Position**, and the server's answer always wins. A client cannot play an illegal **Move**, move its **Opponent**'s pieces, or play out of **Turn**, however it is modified.

This means a chess library on each side: `chess` (Python) on the server, which decides, and `chess.js` in the browser, which only powers the interface — highlighting legal destinations and painting a **Move** before the server replies. The two libraries are not redundant and neither can be removed: deleting the client one costs a round-trip per piece touched, deleting the server one hands the rules to the client.

## Considered Options

- **Client decides, server relays**: one library instead of two, but any client can then cheat or desync the **Game**, and the server has no way to tell a legal **Move** from an invented one.
