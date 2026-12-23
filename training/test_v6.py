"""The v6 reader, against records built by hand.

**A plane decoder that is wrong is wrong quietly.** Every Position it produces
looks like a Position, every Move it names is a Move, and the first sign of
trouble is a training set that teaches nothing -- which is indistinguishable
from the finding this feature exists to report. So the decoding is pinned here
the way `search/` pins its move generation against perft
(ADR-0016): against positions whose answer is known in advance.

Records are built here rather than downloaded. A real chunk is the other half of
this and is checked by `extract.py --verify`, which needs the network; these run
anywhere and fail for a reason you can read.

    python3 -I training/test_v6.py
"""

from __future__ import annotations

import struct
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from v6 import RECORD_BYTES, record  # noqa: E402
from vendor.policy_index import policy_index  # noqa: E402

START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR"

# Bit `n` is rank `n // 8` and file `7 - n % 8`: within a rank's byte the files
# run h to a. Encoded here the way the real archives encode it, which is the
# point -- a helper that agreed with a wrong decoder would pass for ever. The
# mirror was found by `--verify` against a real archive and not by reading the
# format documentation, which does not say.
RANK_1 = 0x0000_0000_0000_00FF
RANK_2 = 0x0000_0000_0000_FF00
RANK_7 = 0x00FF_0000_0000_0000
RANK_8 = 0xFF00_0000_0000_0000


def mask(*squares: str) -> int:
    """A bitboard from square names, so a test reads as chess."""
    bits = 0
    for square in squares:
        file = 7 - "abcdefgh".index(square[0])
        bits |= 1 << (file + 8 * (int(square[1]) - 1))
    return bits


def built(
    *,
    ours: dict[str, int],
    theirs: dict[str, int],
    theirs_pawns_before: int | None = None,
    black_to_move: bool = False,
    castling: tuple[int, int, int, int] = (1, 1, 1, 1),
    rule50: int = 0,
    best: str = "a1b1",
    played: str | None = None,
    input_format: int = 1,
) -> bytes:
    """One v6 record, from bitboards given per piece.

    `ours` and `theirs` are keyed by piece letter, and are the mover's and the
    opponent's -- the record's own terms, not FEN's.
    """
    raw = bytearray(RECORD_BYTES)
    struct.pack_into("<I", raw, 0, 6)
    struct.pack_into("<I", raw, 4, input_format)

    for at, piece in enumerate("PNBRQK"):
        struct.pack_into("<Q", raw, 7440 + at * 8, ours.get(piece, 0))
        struct.pack_into("<Q", raw, 7440 + (at + 6) * 8, theirs.get(piece, 0))

    # The previous position's opponent pawns, which is the only history this
    # reads -- en passant is inferable from nothing else. Plane 13 + 6.
    if theirs_pawns_before is not None:
        struct.pack_into("<Q", raw, 7440 + 19 * 8, theirs_pawns_before)

    raw[8272], raw[8273], raw[8274], raw[8275] = castling
    if input_format == 1:
        raw[8276] = 1 if black_to_move else 0
    else:
        raw[8278] = 0x80 if black_to_move else 0
    raw[8277] = rule50

    struct.pack_into("<H", raw, 8346, policy_index.index(best))
    struct.pack_into("<H", raw, 8344, policy_index.index(played if played else best))
    return bytes(raw)


def opening(**overrides) -> bytes:
    """The starting position, from the mover's side. Identical for both movers,
    which is what makes it the one position a mirror bug cannot hide in --
    hence `black_opening` below, which is not symmetrical."""
    return built(
        ours={"P": RANK_2, "R": mask("a1", "h1"), "N": mask("b1", "g1"),
              "B": mask("c1", "f1"), "Q": mask("d1"), "K": mask("e1")},
        theirs={"P": RANK_7, "R": mask("a8", "h8"), "N": mask("b8", "g8"),
                "B": mask("c8", "f8"), "Q": mask("d8"), "K": mask("e8")},
        **overrides,
    )


FAILURES: list[str] = []


def check(what: str, got, want) -> None:
    if got != want:
        FAILURES.append(f"{what}\n    got  {got!r}\n    want {want!r}")


# ---- the gate: a record of the starting position decodes to the starting FEN

start = record(opening(best="e2e4"))
check("the starting position decodes to the starting FEN",
      start.fen, f"{START} w KQkq - 0 1")
check("a Move from the mover's side needs no flipping", start.best, "e2e4")

# ---- the mirror, which is the likeliest thing to be wrong

# Black to move, one ply in: White has played e4, so from Black's side its own
# pawns are on "rank 2" and White's e-pawn sits on the mover's rank 5.
black = record(
    built(
        ours={"P": RANK_2, "R": mask("a1", "h1"), "N": mask("b1", "g1"),
              "B": mask("c1", "f1"), "Q": mask("d1"), "K": mask("e1")},
        theirs={"P": (RANK_7 & ~mask("e7")) | mask("e5"), "R": mask("a8", "h8"),
                "N": mask("b8", "g8"), "B": mask("c8", "f8"), "Q": mask("d8"),
                "K": mask("e8")},
        black_to_move=True,
        best="e2e4",
        rule50=0,
    )
)
check("a Black-to-move record decodes the right way up",
      black.fen, "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")
check("a Black-to-move Move is mirrored off the mover's side", black.best, "e7e5")

# ---- castling, both namings

check("castling rights are ours-and-theirs, not white-and-black",
      # us_ooo and them_oo, with Black to move: Black may castle long and White
      # short. FEN writes them in KQkq order whoever is moving.
      record(opening(black_to_move=True, castling=(1, 0, 0, 1))).fen.split()[2], "Kq")
check("no rights at all is a dash",
      record(opening(castling=(0, 0, 0, 0))).fen.split()[2], "-")

# A king on e1 makes `e1h1` castling; a rook there makes it a rook Move.
kings = record(
    built(ours={"K": mask("e1"), "R": mask("h1")}, theirs={"K": mask("e8")},
          castling=(0, 1, 0, 0), best="e1h1")
)
check("king-to-rook is rewritten as the two squares chess.js emits",
      kings.best, "e1g1")
rooks = record(
    built(ours={"R": mask("e1", "h1"), "K": mask("a1")}, theirs={"K": mask("e8")},
          castling=(0, 0, 0, 0), best="e1h1")
)
check("a rook on e1 keeps its own Move", rooks.best, "e1h1")

# ---- the fields that are carried, and the one that is not

check("the halfmove clock is the record's", record(opening(rule50=37)).fen.split()[4], "37")
check("the fullmove number is written as 1, because it is not stored",
      record(opening(rule50=37)).fen.split()[5], "1")

# ---- the label, and the label this feature rejected

both = record(opening(best="e2e4", played="d2d4"))
check("best_idx is the label", both.best, "e2e4")
check("played_idx is kept beside it", both.played, "d2d4")

# ---- en passant, which the record does not store

check("no history means no en passant", record(opening(best="e2e4")).fen.split()[3], "-")

# Black has just played g7g5 and White's h-pawn may take it. In the mover's
# coordinates the opponent's pawns sit on rank index 6 and arrive at index 4.
ep = record(
    built(
        ours={"P": mask("h5"), "K": mask("e1")},
        theirs={"P": mask("f7", "g5"), "K": mask("e8")},
        theirs_pawns_before=mask("f7", "g7"),
        castling=(0, 0, 0, 0),
        best="h5g6",
    )
)
check("a double pawn move in the history is an en passant square",
      ep.fen, "4k3/5p2/8/6pP/8/8/8/4K3 w - g6 0 1")
check("and the capture onto it is a Move chess.js will generate", ep.best, "h5g6")

# The same board with no double move behind it: the pawn was already on g5.
quiet = record(
    built(
        ours={"P": mask("h5"), "K": mask("e1")},
        theirs={"P": mask("f7", "g5"), "K": mask("e8")},
        theirs_pawns_before=mask("f7", "g5"),
        castling=(0, 0, 0, 0),
        best="h5h6",
    )
)
check("a pawn that did not just move leaves no en passant square",
      quiet.fen.split()[3], "-")

# Black to move, so the skipped square is on rank 3 of the real board.
ep_black = record(
    built(
        ours={"P": mask("h5"), "K": mask("e1")},
        theirs={"P": mask("g5"), "K": mask("e8")},
        theirs_pawns_before=mask("g7"),
        black_to_move=True,
        castling=(0, 0, 0, 0),
        best="h5g6",
    )
)
check("a Black mover's en passant square is on rank 3", ep_black.fen.split()[3], "g3")

# ---- promotion: the plain entry is the knight

promo = record(
    built(ours={"P": mask("b7"), "K": mask("e1")}, theirs={"K": mask("e8")},
          castling=(0, 0, 0, 0), best="b7b8")
)
check("an unsuffixed pawn Move to the last rank is a knight promotion",
      promo.best, "b7b8n")
queen = record(
    built(ours={"P": mask("b7"), "K": mask("e1")}, theirs={"K": mask("e8")},
          castling=(0, 0, 0, 0), best="b7b8q")
)
check("a suffixed one says which piece it is", queen.best, "b7b8q")
rook = record(
    built(ours={"R": mask("b7"), "K": mask("e1")}, theirs={"K": mask("e8")},
          castling=(0, 0, 0, 0), best="b7b8")
)
check("a rook reaching the last rank is not promoting anything", rook.best, "b7b8")

# ---- refusals

for what, raw in [
    ("a short record", b"\x00" * 10),
    ("a v5 record", struct.pack("<I", 5) + b"\x00" * (RECORD_BYTES - 4)),
    ("a position with nothing on it", built(ours={}, theirs={})),
]:
    try:
        record(raw)
    except ValueError:
        pass
    else:
        FAILURES.append(f"{what} was read instead of refused")

if FAILURES:
    print(f"{len(FAILURES)} failed:\n\n" + "\n\n".join(FAILURES))
    raise SystemExit(1)
print("v6 reader: all checks passed")
