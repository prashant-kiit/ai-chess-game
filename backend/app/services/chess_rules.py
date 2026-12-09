"""The rules of chess, and the only module in the codebase that imports `chess`.

The server is the sole authority on what is legal — ADR-0002. Everything else
talks to this module, so there is exactly one place the rules are decided and
nothing else has to know which library decides them.

Pure, and deliberately so: a FEN in, a UCI Move applied, SAN / FEN / Ending
out. No session, no socket, no Game. That is what makes the draw-rule matrix
cheap to test — `spec.md#seams`, seam 2.
"""

from dataclasses import dataclass

import chess

from app.models import Colour, GameResult, Termination

# The two Colours, each way round. `chess` says White with `True`.
_COLOURS = {chess.WHITE: Colour.WHITE, chess.BLACK: Colour.BLACK}
_WINNERS = {chess.WHITE: GameResult.WHITE_WON, chess.BLACK: GameResult.BLACK_WON}


class IllegalMove(Exception):
    """The UCI offered is not a Move this Position allows.

    One exception for every way a UCI can fail — the rules forbid it, or it was
    never a Move to begin with. GLOSSARY.md, *Move*: only legal actions are
    Moves, and an illegal attempt never becomes one. The distinction between a
    forbidden Move and an unparseable string is of no use to a client that can
    do nothing but revert either way.
    """


@dataclass(frozen=True)
class Ending:
    """How a Game ended, and for whom.

    The two travel together because neither is much use alone: a Result does
    not say what produced it and a Termination does not say who it favoured.
    Resignation is the one Termination that never appears here — it is a
    Player's decision, not a consequence of a Position.
    """

    result: GameResult
    termination: Termination


@dataclass(frozen=True)
class AppliedMove:
    """One Move, played from the Position it was legal in.

    `san` and `fen` are what the `moves` row stores — GLOSSARY.md names a
    column after the notation, because the notation is the thing that varies.
    """

    san: str
    fen: str
    # `None` while the Game continues, which is almost every Move.
    ending: Ending | None


class Position:
    """A Game's board at one moment, as the server has it.

    Wraps `chess.Board` rather than exposing it, so no caller ends up holding a
    board it could mutate behind this module's back.
    """

    def __init__(self, board: chess.Board) -> None:
        self._board = board

    @property
    def turn(self) -> Colour:
        """The Colour to move — GLOSSARY.md, *Turn*.

        How the server catches a Player moving their Opponent's pieces. It is
        read off the Position and never off the Ply count, because the Position
        is what the rules are applied to.
        """
        return _COLOURS[self._board.turn]

    def play(self, uci: str) -> AppliedMove:
        """Apply `uci` to a copy of this Position and report the result.

        A copy, so a Position is never changed by being played from.

        Promotions arrive as a five-character UCI (`e7e8q`); `parse_uci` takes
        those as they come, so there is nothing to special-case here.
        """
        board = self._board.copy()
        try:
            move = board.parse_uci(uci)
        except ValueError as exc:
            # `chess` raises `InvalidMoveError` for a string that is not a UCI
            # and `IllegalMoveError` for one the Position forbids. Both are
            # `ValueError`, and both are the same answer to the client.
            raise IllegalMove(f"{uci!r} is not a legal Move here") from exc
        san = board.san_and_push(move)
        return AppliedMove(san=san, fen=board.fen(), ending=_ending(board))


def position(fen: str) -> Position:
    """The Position a FEN describes."""
    return Position(chess.Board(fen))


def _ending(board: chess.Board) -> Ending | None:
    """How this Position ends the Game, or `None` if it does not.

    Every answer comes from `chess` — ADR-0002 puts the rules in one library
    and this module is the only thing that talks to it, so nothing here
    re-implements insufficient material or counts half-moves.

    `board.ending()` is deliberately not used. Without `claim_draw` it does
    not see the fifty-move rule, and with it the Game also ends on threefold
    repetition — which is out of scope, and would be a draw the UI cannot
    express. Naming the four Terminations instead keeps repetition unwired.

    The order is FIDE's. A Move that both mates and brings the half-move clock
    to a hundred is a checkmate, not a draw, so checkmate is asked first.
    """
    if board.is_checkmate():
        # The Colour to move is the mated one, so the Move that landed won.
        return Ending(result=_WINNERS[not board.turn], termination=Termination.CHECKMATE)
    if board.is_stalemate():
        return Ending(result=GameResult.DRAW, termination=Termination.STALEMATE)
    if board.is_insufficient_material():
        return Ending(result=GameResult.DRAW, termination=Termination.INSUFFICIENT_MATERIAL)
    if board.is_fifty_moves():
        return Ending(result=GameResult.DRAW, termination=Termination.FIFTY_MOVE)
    return None
