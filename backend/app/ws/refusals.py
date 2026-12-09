"""Turning a service's named refusal into the code a client branches on.

Both `invite:*` and `game:*` work the same way: the service raises one
exception per rule it enforces and knows nothing about the protocol, and the
handler module owns the mapping from those exceptions to `error` codes.

The mapping itself stays in each handler module — the codes are that family's
business. This is only the lookup, which is identical for both and has one
awkward requirement in common: it runs inside `endpoint._dispatch`'s `except`,
where raising would take the socket down with it.
"""

import logging
from collections.abc import Mapping

from app.ws import protocol

logger = logging.getLogger(__name__)

# Bound to the refusal family being looked up, because a `Mapping` is invariant
# in its key: each module's table is keyed by its own base exception.
type Refusals[E: Exception] = Mapping[type[E], str]


def code_for[E: Exception](codes: Refusals[E], exc: E) -> str:
    """The `error` code for this refusal, or `internal_error` if it has none.

    A refusal nobody gave a code to still reaches the client. Looking it up
    with `[]` would raise a `KeyError` from inside an `except` block and drop
    the connection, which is a far worse answer than a vague code — and the
    exception's own message was written for the client either way.
    """
    code = codes.get(type(exc))
    if code is None:
        logger.error("no error code for %s; add one to its REFUSAL_CODES", type(exc).__name__)
        return protocol.INTERNAL_ERROR
    return code
