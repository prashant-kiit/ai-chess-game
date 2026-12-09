"""The rules themselves — seam 2, `spec.md#seams`.

A Position in, a Move applied, SAN / FEN / Termination out. No database, no
sockets. This seam exists so the draw-rule matrix can be built from named FEN
constants instead of routing twenty Positions through the app boundary, which
would test the transport twenty times over and the rules once.

Every Position below is a literal FEN, never the product of playing twenty
Moves: a constant can be read and checked against a board, while a sequence of
Moves has to be replayed in your head before you know what is being asserted.
"""

import pytest

from app.models import Colour, GameResult, Termination
from app.services import chess_rules

# The standard starting Position. Nothing special about it — it is the Position
# for every claim that is not about an ending.
OPENING = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

# A back-rank mate, one Move away. Black's king is boxed in by its own pawns,
# so the rook arriving on the eighth rank ends it.
BEFORE_BACK_RANK_MATE = "6k1/5ppp/8/8/8/8/8/R6K w - - 0 1"

# The same mate with the Colours swapped, so "the Player who moved won" is
# asserted in both directions rather than once.
BEFORE_BACK_RANK_MATE_BY_BLACK = "r6k/8/8/8/8/8/5PPP/6K1 b - - 0 1"

# The textbook queen-to-f7 stalemate: Black's king on h8 is not in check, and
# the white king on g6 covers every square it could run to.
BEFORE_STALEMATE = "7k/8/6K1/8/8/8/8/5Q2 w - - 0 1"

# White's king is about to take Black's last piece, leaving king against king.
BEFORE_LAST_PIECE_TAKEN = "1n5k/2K5/8/8/8/8/8/8 w - - 0 1"

# Ninety-nine half-moves without a capture or a pawn Move. One more quiet Move
# and the fifty-move rule ends it.
BEFORE_FIFTIETH_MOVE = "7k/8/8/8/8/8/8/R6K w - - 99 60"

# A white pawn one square from the eighth rank, with both kings well clear of
# it. Black keeps a pawn so that promoting to a knight or a bishop does not
# leave material too thin to mate with and draw on the spot — which it would:
# king and knight against king is one of the Positions `chess` calls
# insufficient.
BEFORE_PROMOTION = "8/4P3/8/8/8/8/p7/K6k w - - 0 1"


def test_a_legal_move_returns_its_san_and_the_resulting_position() -> None:
    applied = chess_rules.position(OPENING).play("e2e4")

    assert applied.san == "e4"
    assert applied.fen == "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"


@pytest.mark.parametrize(
    ("uci", "why"),
    [
        ("e2e5", "a pawn does not reach e5 from e2"),
        ("e7e5", "that is Black's pawn and it is White's Turn"),
        ("a1a8", "the rook is blocked by its own pawn"),
        ("e1g1", "castling through a bishop and a knight"),
        ("e2e4q", "a promotion by a pawn that is not promoting"),
        ("zzzz", "not a square anybody could name"),
        ("e2", "too short to be a UCI Move"),
        ("", "empty"),
    ],
)
def test_an_illegal_uci_is_refused(uci: str, why: str) -> None:
    """One refusal for every way a UCI can fail — GLOSSARY.md, *Move*.

    An illegal attempt never becomes a Move, and the client gets one code
    whether it sent a Move the rules forbid or a string that is not a Move at
    all. Both mean the same thing to it: that is not going to happen.
    """
    with pytest.raises(chess_rules.IllegalMove):
        chess_rules.position(OPENING).play(uci)


@pytest.mark.parametrize(
    ("fen", "colour"),
    [(OPENING, Colour.WHITE), (BEFORE_BACK_RANK_MATE_BY_BLACK, Colour.BLACK)],
)
def test_a_position_knows_whose_turn_it_is(fen: str, colour: Colour) -> None:
    """Which is how the server tells a Player moving their Opponent's pieces."""
    assert chess_rules.position(fen).turn is colour


@pytest.mark.parametrize(
    ("fen", "uci", "san", "after", "result", "termination"),
    [
        (
            BEFORE_BACK_RANK_MATE,
            "a1a8",
            "Ra8#",
            "R5k1/5ppp/8/8/8/8/8/7K b - - 1 1",
            GameResult.WHITE_WON,
            Termination.CHECKMATE,
        ),
        (
            BEFORE_BACK_RANK_MATE_BY_BLACK,
            "a8a1",
            "Ra1#",
            "7k/8/8/8/8/8/5PPP/r5K1 w - - 1 2",
            GameResult.BLACK_WON,
            Termination.CHECKMATE,
        ),
        (
            BEFORE_STALEMATE,
            "f1f7",
            "Qf7",
            "7k/5Q2/6K1/8/8/8/8/8 b - - 1 1",
            GameResult.DRAW,
            Termination.STALEMATE,
        ),
        (
            BEFORE_LAST_PIECE_TAKEN,
            "c7b8",
            "Kxb8",
            "1K5k/8/8/8/8/8/8/8 b - - 0 1",
            GameResult.DRAW,
            Termination.INSUFFICIENT_MATERIAL,
        ),
        (
            BEFORE_FIFTIETH_MOVE,
            "a1a2",
            "Ra2",
            # The half-move clock reaching a hundred is the whole claim here,
            # which is why the resulting FEN is worth spelling out.
            "7k/8/8/8/8/8/R7/7K b - - 100 60",
            GameResult.DRAW,
            Termination.FIFTY_MOVE,
        ),
    ],
    ids=["checkmate-by-white", "checkmate-by-black", "stalemate", "insufficient", "fifty-move"],
)
def test_a_move_that_ends_the_game_reports_the_result_and_the_termination(
    fen: str, uci: str, san: str, after: str, result: GameResult, termination: Termination
) -> None:
    """Every Termination a Move can produce — GLOSSARY.md, *Termination*.

    Resignation is the one that is missing, and the only one the rules have no
    say in: it is a Player's decision, not a consequence of a Position.

    All three of this seam's outputs are asserted — SAN, the resulting FEN and
    the Termination (`spec.md#seams`). The FEN is the one the `moves` row will
    carry and the one a reconnecting Player is resynced to, so a Termination
    reported over a wrong Position would be a Game frozen on the wrong board.
    """
    applied = chess_rules.position(fen).play(uci)

    assert applied.san == san
    assert applied.fen == after
    assert applied.ending == chess_rules.Ending(result=result, termination=termination)


def test_playing_from_a_position_leaves_it_as_it_was() -> None:
    """A Position is a value, not a board somebody is moving pieces on.

    If `play` mutated its Position, the second Move here would be Black's Turn
    arriving on White's and come back refused.
    """
    opening = chess_rules.position(OPENING)

    assert opening.play("e2e4").san == "e4"
    assert opening.play("d2d4").san == "d4"


def test_a_move_that_ends_nothing_reports_no_ending() -> None:
    assert chess_rules.position(OPENING).play("e2e4").ending is None


@pytest.mark.parametrize(
    ("uci", "san", "promoted"),
    [
        ("e7e8q", "e8=Q", "4Q3"),
        ("e7e8n", "e8=N", "4N3"),
        ("e7e8r", "e8=R", "4R3"),
        ("e7e8b", "e8=B", "4B3"),
    ],
)
def test_a_promotion_arrives_as_a_five_character_uci(uci: str, san: str, promoted: str) -> None:
    """The fifth character is the piece, and it is not the server's to assume.

    The resulting FEN is asserted and not only the SAN, because the piece that
    actually landed on e8 is the whole point: a server that dropped the fifth
    character would promote to a queen every time and still write a plausible
    SAN for it.
    """
    applied = chess_rules.position(BEFORE_PROMOTION).play(uci)

    assert applied.san == san
    assert applied.fen == f"{promoted}/8/8/8/8/8/p7/K6k b - - 0 1"
    assert applied.ending is None
