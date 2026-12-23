"""One v6 training record, read.

The Lc0 training format carries no FEN. It carries 104 bitboards of position
history, four castling bytes, a rule-50 count, a side-to-move bit and -- the
reason this feature wants v6 at all -- ``best_idx``, the index of the Move the
search's visits favoured. So a **Position** is reconstructed here and a **Move**
is looked up in a vendored table, and neither is guessed at.

Layout, from the Lc0 wiki (``V6TrainingData``, 8356 bytes, packed):

    offset  size  field
         0     4  version
         4     4  input_format
         8  7432  probabilities[1858]
      7440   832  planes[104]
      8272     4  castling us_ooo, us_oo, them_ooo, them_oo
      8276     1  side_to_move_or_enpassant
      8277     1  rule50_count
      8278     1  invariance_info
      8340     4  visits
      8344     2  played_idx
      8346     2  best_idx

**Everything in here is relative to the side to move.** Lc0 stores the board
with the mover at the bottom, always, so a record where Black moves decodes
through a vertically mirrored board and a colour swap. That is the single
likeliest thing to get wrong and the reason ``test_v6.py`` checks a Black-to-move
record and not only a White one.

https://lczero.org/dev/wiki/training-data-format-versions/
https://github.com/LeelaChessZero/lc0/blob/master/src/neural/encoder.cc
"""

from __future__ import annotations

import struct
import sys
from dataclasses import dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent / "vendor"))
from policy_index import policy_index  # noqa: E402

RECORD_BYTES = 8356

if len(policy_index) != 1858:
    raise SystemExit(f"vendored policy_index has {len(policy_index)} entries, not 1858")

# Offsets, named rather than sprinkled: an off-by-eight in here decodes every
# record to a plausible different position.
_VERSION = 0
_INPUT_FORMAT = 4
_PLANES = 7440
_CASTLING = 8272
_STM_OR_EP = 8276
_RULE50 = 8277
_INVARIANCE = 8278
_PLAYED_IDX = 8344
_BEST_IDX = 8346

# Planes per position, and the order within one. From `encoder.cc`: ours
# P N B R Q K, then theirs P N B R Q K, then repetitions.
_PLANES_PER_POSITION = 13
_PIECES = "PNBRQK"

# Input format 3 and later put the en passant column in `side_to_move_or_enpassant`
# and move the side-to-move bit into `invariance_info`. Format 1 keeps the side
# to move where its name says.
_CLASSICAL_INPUT = 1
_STM_BIT = 0x80


@dataclass(frozen=True)
class Record:
    """What one record says, in the terms this repo uses."""

    fen: str
    """The **Position**, written the way `games.fen` writes one."""
    best: str
    """The **Move** the visits favoured, in UCI, as `chess.js` would write it."""
    played: str
    """The Move actually played, which exploration noise may have displaced.
    Kept so that the choice of label can be measured rather than argued."""


def records(blob: bytes):
    """Every record in one decompressed chunk.

    Refuses a short tail rather than ignoring one: a chunk that does not divide
    into whole records is a chunk this does not understand, and reading most of
    it would put rows nobody can account for into a training set.
    """
    if len(blob) % RECORD_BYTES != 0:
        raise ValueError(
            f"{len(blob)} bytes is not a whole number of {RECORD_BYTES}-byte records"
        )
    for at in range(0, len(blob), RECORD_BYTES):
        yield record(blob[at : at + RECORD_BYTES])


def record(raw: bytes) -> Record:
    """One record, as a Position and the two Moves."""
    if len(raw) != RECORD_BYTES:
        raise ValueError(f"a v6 record is {RECORD_BYTES} bytes, not {len(raw)}")

    version = struct.unpack_from("<I", raw, _VERSION)[0]
    if version != 6:
        raise ValueError(f"record says version {version}, and this reads v6")

    input_format = struct.unpack_from("<I", raw, _INPUT_FORMAT)[0]
    invariance = raw[_INVARIANCE]

    # Who is to move, from whichever field this input format keeps it in.
    if input_format == _CLASSICAL_INPUT:
        black_to_move = raw[_STM_OR_EP] != 0
    else:
        black_to_move = bool(invariance & _STM_BIT)

    board = _board(raw, black_to_move)
    fen = " ".join(
        [
            board,
            "b" if black_to_move else "w",
            _castling(raw, black_to_move),
            _en_passant(raw, black_to_move),
            str(raw[_RULE50]),
            # **Not in the record.** The fullmove number is not stored, so it is
            # written as 1 and is the one field of a decoded FEN that means
            # nothing. Nothing downstream reads it: a Decider is shown a Position
            # and `UNKNOWNS` in `llm.ts` already says the history is unknown.
            "1",
        ]
    )

    return Record(
        fen=fen,
        best=_move(struct.unpack_from("<H", raw, _BEST_IDX)[0], board, black_to_move),
        played=_move(struct.unpack_from("<H", raw, _PLAYED_IDX)[0], board, black_to_move),
    )


def _board(raw: bytes, black_to_move: bool) -> str:
    """The piece placement field, from the most recent position's 13 planes.

    The planes hold the mover's pieces as "ours", so for Black they are read out
    mirrored and recoloured. Only the first position of the 8 is read: the other
    seven are history, which a **Position** does not carry.
    """
    squares: dict[int, str] = {}

    for plane in range(12):
        mask = struct.unpack_from("<Q", raw, _PLANES + plane * 8)[0]
        piece = _PIECES[plane % 6]
        # Planes 0-5 are the side to move's, 6-11 the opponent's. In FEN, case is
        # colour and not side, so a Black mover's "ours" is lower case.
        mine = plane < 6
        white = mine != black_to_move
        letter = piece if white else piece.lower()

        for square in range(64):
            if mask & (1 << square):
                squares[_unmirrored(square, black_to_move)] = letter

    if len(squares) < 2:
        raise ValueError("decoded a position with fewer than two pieces on it")

    # Bit `square` is rank `square // 8` and file **`7 - square % 8`**: the files
    # run h to a within a rank's byte, not a to h.
    #
    # **Found by the real-archive check and not by reasoning.** Built from the
    # documented layout alone this read files a-to-h, which decodes the opening
    # as `rnbkqbnr` — a back rank that is palindromic apart from the king and
    # queen, so a mirror shows up as exactly those two having traded places and
    # as nothing else. Every other piece in every other position looked right.
    # That is the whole argument for `extract.py --verify`: a decoder wrong in
    # this way produces legal-looking Positions for ever.
    #
    # FEN writes rank 8 first.
    ranks = []
    for rank in range(7, -1, -1):
        row, empty = "", 0
        for file in range(8):
            letter = squares.get(rank * 8 + (7 - file))
            if letter is None:
                empty += 1
                continue
            if empty:
                row += str(empty)
                empty = 0
            row += letter
        if empty:
            row += str(empty)
        ranks.append(row)
    return "/".join(ranks)


def _unmirrored(square: int, black_to_move: bool) -> int:
    """A square on the mover's board, as a square on the real one."""
    if not black_to_move:
        return square
    return (7 - square // 8) * 8 + square % 8


def _castling(raw: bytes, black_to_move: bool) -> str:
    """The castling field. The record says ours and theirs; FEN says white and
    black, so for a Black mover the two pairs trade places."""
    us_ooo, us_oo, them_ooo, them_oo = (bool(byte) for byte in raw[_CASTLING : _CASTLING + 4])
    white_oo, white_ooo, black_oo, black_ooo = (
        (them_oo, them_ooo, us_oo, us_ooo) if black_to_move else (us_oo, us_ooo, them_oo, them_ooo)
    )
    rights = "".join(
        [
            "K" if white_oo else "",
            "Q" if white_ooo else "",
            "k" if black_oo else "",
            "q" if black_ooo else "",
        ]
    )
    return rights or "-"


def _en_passant(raw: bytes, black_to_move: bool) -> str:
    """The en passant square, inferred from the history planes.

    **The record does not store it.** That is not an omission: the format
    carries eight positions of history precisely so the net can see that a pawn
    has just moved two squares, and the en passant square is that and nothing
    else. Read only from the current field, a Position where en passant was
    legal comes out of here as `-` and the **Move** `best_idx` names is then a
    Move `chess.js` will not generate — which is how this was found, as 6 rows in
    20688 whose label was a pawn capturing an empty square.

    So the opponent's pawns are compared across the two most recent positions. A
    pawn that left the opponent's second rank and arrived two squares later, on
    the same file, skipped the square between them.

    All of this is in the mover's coordinates, where the opponent's pawns
    advance from rank index 6 to rank index 4, so the square skipped is at rank
    index 5.
    """
    now = struct.unpack_from("<Q", raw, _PLANES + 6 * 8)[0]
    before = struct.unpack_from("<Q", raw, _PLANES + (_PLANES_PER_POSITION + 6) * 8)[0]

    left = before & ~now & (0xFF << (6 * 8))
    arrived = now & ~before & (0xFF << (4 * 8))
    if not left or not arrived:
        return "-"

    # One file, or this is not a double pawn move: two pawns that moved at once
    # is not a Position, and a capture off the second rank leaves the file empty
    # on arrival. Compared as files so that the two squares have to line up.
    files_left = (left >> (6 * 8)) & 0xFF
    files_arrived = (arrived >> (4 * 8)) & 0xFF
    shared = files_left & files_arrived
    if shared == 0 or shared & (shared - 1):
        return "-"

    file = 7 - (shared.bit_length() - 1)
    # Rank index 5 in the mover's coordinates: rank 6 on the real board when the
    # mover is White, and rank 3 when the mover is Black.
    return f"{'abcdefgh'[file]}{3 if black_to_move else 6}"


def _move(index: int, board: str, black_to_move: bool) -> str:
    """The Move at a policy index, as UCI on the real board.

    Two translations, both of them the vendored table's doing rather than this
    feature's: the entry is written from the mover's side, and castling is
    written king-to-rook.
    """
    if not 0 <= index < len(policy_index):
        raise ValueError(f"policy index {index} is outside the 1858")

    uci = policy_index[index]
    if black_to_move:
        uci = _flipped(uci)

    return _castling_uci(_promotion(uci, board), board)


def _promotion(uci: str, board: str) -> str:
    """A pawn reaching the last rank, with the piece it becomes spelled out.

    **The plain entry is the knight promotion.** The table suffixes only `q`,
    `r` and `b`, and lc0 promotes to one of four pieces
    (`kPromotions[] = {kQueen, kRook, kBishop, kKnight}` in `board.cc`), so the
    missing one is what an unsuffixed Move to the last rank means. Confirmed
    against a real archive rather than reasoned about: over 20688 records the
    labels were `q` 36, `b` 3, `r` 2 and plain 2, which is the shape real
    promotions have — queens almost always, a knight almost never — and is the
    opposite of what a plain-means-queen reading would produce.

    **Only for a pawn.** `a7a8` is a rook's Move as readily as a promotion, so
    the board is consulted. A Move that is not a pawn's is returned untouched.
    """
    if len(uci) != 4 or uci[3] not in "18":
        return uci
    piece = _at(board, _square(uci[:2]))
    if piece is None or piece.lower() != "p":
        return uci
    return f"{uci}n"


def _square(name: str) -> int:
    """A square's name as its index, a1 at 0."""
    return "abcdefgh".index(name[0]) + 8 * (int(name[1]) - 1)


def _flipped(uci: str) -> str:
    """The same Move with every rank mirrored, which is what turns a Black
    mover's table entry into a Move on the real board."""
    out = ""
    for at, char in enumerate(uci):
        out += str(9 - int(char)) if at in (1, 3) else char
    return out


def _castling_uci(uci: str, board: str) -> str:
    """King-to-rook rewritten as the two squares `chess.js` emits.

    **Only when a king is on the from-square.** `a1h1` is a rook's Move and
    `e1h1` is castling, and the difference is what is standing there — so the
    board is consulted rather than the squares alone, and a rook that happens to
    sit on e1 does not have its Move rewritten.
    """
    castles = {"e1h1": "e1g1", "e1a1": "e1c1", "e8h8": "e8g8", "e8a8": "e8c8"}
    if uci not in castles:
        return uci

    rank = 7 if uci[1] == "8" else 0
    king = "k" if rank == 7 else "K"
    return castles[uci] if _at(board, _square(uci[:2])) == king else uci


def _at(board: str, square: int) -> str | None:
    """What stands on a square of a piece-placement field."""
    rows = board.split("/")
    row = rows[7 - square // 8]
    file = 0
    for char in row:
        if char.isdigit():
            file += int(char)
        else:
            if file == square % 8:
                return char
            file += 1
    return None
