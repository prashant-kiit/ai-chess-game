"""Lc0 training chunks in, training rows out, keeping nothing.

One pass over a set of archives from `storage.lczero.org`, emitting
`{fen, best, played, game}` as JSONL and **deleting each archive once it has
been read**. A v6 record is 8356 bytes and a row is about a hundred, so the rows
are megabytes where the archives are gigabytes -- and this machine has 30 GB
free, which is the whole reason nothing accumulates.

    python3 -I training/extract.py --run <name> --out rows.jsonl <archive>...
    python3 -I training/extract.py --verify <archive>

`--verify` is the check that matters and the one the tests cannot do: it decodes
the first record of each game in a **real** archive and reports how many of them
are the starting position. `test_v6.py` pins the decoding against records built
by hand, which proves the layout was implemented as documented; only a real
archive proves the layout was documented correctly.

**One run, named.** Archives span 2018 to 2026 across runs of wildly different
strength, so "Lc0 self-play" names no particular teacher. `--run` is recorded in
the output's header and is not optional.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import sys
import tarfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from v6 import RECORD_BYTES, records  # noqa: E402

START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR"


def standard(blob: bytes) -> bool:
    """Whether a game began from the standard starting position.

    **Chess960 is in these archives**, found by `--verify`: 3 of the first 40
    games of `test80/training-run1-test80-20240714-2317.tar` start from a
    shuffled back rank. They are dropped, for two reasons.

    The **Suite** this feature is measured over excludes Chess960 broadcasts, so
    training on Chess960 Positions would teach a distribution nothing ever asks
    about. And the vendored policy table writes castling king-to-rook precisely
    *because* of Chess960 -- on a shuffled back rank the king is not on `e1`, so
    `_castling_uci` cannot rewrite it and the **Move** would reach a **Decider**
    in a notation `chess.js` does not use.

    Decided per game and not per record: a game is Chess960 or it is not, and its
    later Positions say nothing about which.
    """
    return next(records(blob)).fen.startswith(f"{START} w ")


def main() -> int:
    parsed = parser().parse_args()
    archives = [Path(name) for name in parsed.archives]

    missing = [str(path) for path in archives if not path.is_file()]
    if missing:
        print(f"not a file: {', '.join(missing)}", file=sys.stderr)
        return 2

    if parsed.verify:
        return verify(archives)
    return extract(archives, Path(parsed.out), parsed.run, parsed.keep)


def parser() -> argparse.ArgumentParser:
    it = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    it.add_argument("archives", nargs="+", help="downloaded training archives (plain .tar)")
    it.add_argument("--run", help="the Lc0 run these came from, recorded in the output")
    it.add_argument("--out", default="rows.jsonl", help="where the rows go")
    it.add_argument(
        "--verify",
        action="store_true",
        help="decode each game's first record and report how many are the starting position",
    )
    it.add_argument(
        "--keep",
        action="store_true",
        help="do not delete each archive after reading it (for a first run you want to repeat)",
    )
    return it


def extract(archives: list[Path], out: Path, run: str | None, keep: bool) -> int:
    """Every record of every archive, as one row each.

    The game id is the name of the file inside the archive -- Lc0 writes one
    `.gz` per game -- and it is carried on every row because the held-out split
    is **by game and never by Position**: self-play games share openings
    heavily, so a per-Position split puts the same opening on both sides of it
    (issue 06).
    """
    if run is None:
        print("--run is not optional: say which Lc0 run these are", file=sys.stderr)
        return 2

    rows, shuffled = 0, 0
    digest = hashlib.sha256()
    with out.open("w", encoding="utf8") as handle:
        for archive in archives:
            for game, blob in games(archive):
                if not standard(blob):
                    shuffled += 1
                    continue
                for one in records(blob):
                    line = json.dumps(
                        {"fen": one.fen, "best": one.best, "played": one.played, "game": game},
                        separators=(",", ":"),
                    )
                    handle.write(line + "\n")
                    digest.update(line.encode("utf8"))
                    rows += 1
            # **After the archive, not after the row.** A crash leaves the
            # archive on disk and the rows written so far, which is a re-run
            # rather than a re-download.
            if not keep:
                archive.unlink()
            print(f"{archive.name}: {rows} rows so far", file=sys.stderr)

    print(
        json.dumps(
            {
                "run": run,
                "rows": rows,
                "chess960GamesDropped": shuffled,
                "sha256": digest.hexdigest(),
                "out": str(out),
            },
            indent=2,
        )
    )
    return 0


def verify(archives: list[Path]) -> int:
    """Decode each game's first record and say how many are the starting position.

    **The gate the hand-built tests cannot be.** They prove the layout was
    implemented as the wiki documents it; this proves the wiki was right, on real
    bytes. Self-play games start from the opening position, so a decoder whose
    plane order or bit mapping is wrong reports a low share here and every
    number downstream of it is confidently wrong.
    """
    first, right, shuffled, examples = 0, 0, 0, []
    for archive in archives:
        for game, blob in games(archive):
            one = next(records(blob))
            first += 1
            if one.fen.startswith(f"{START} w "):
                right += 1
            elif shuffled_back_rank(one.fen):
                shuffled += 1
            elif len(examples) < 3:
                examples.append(f"{game}: {one.fen}")

    if first == 0:
        print("no games in those archives", file=sys.stderr)
        return 2

    print(
        f"{right} of {first} games start from the starting position, "
        f"{shuffled} from a Chess960 one ({first - right - shuffled} neither)"
    )
    for example in examples:
        print(f"  neither: {example}")

    # **A Chess960 game is not a decoding failure**, and the share of them is a
    # property of the run rather than of this code -- they are dropped by
    # `extract`. A game that is neither is the decoder being wrong, which is what
    # this exists to catch, so only that fails.
    return 0 if right + shuffled == first else 1


def shuffled_back_rank(fen: str) -> bool:
    """Whether a FEN is a Chess960 start: both back ranks a permutation of the
    standard one, both pawn ranks full, nothing else on the board."""
    rows = fen.split()[0].split("/")
    return (
        len(rows) == 8
        and sorted(rows[0]) == sorted("rnbqkbnr")
        and sorted(rows[7]) == sorted("RNBQKBNR")
        and rows[1] == "pppppppp"
        and rows[6] == "PPPPPPPP"
        and all(row == "8" for row in rows[2:6])
    )


def games(archive: Path):
    """Each game in one archive, as `(id, decompressed bytes)`.

    Streamed, one member at a time: an archive holds thousands of games and a
    whole one in memory is gigabytes for no reason.
    """
    # `r:*` and not `r:gz`: the archives on storage.lczero.org are **plain
    # tars** whose members are each separately gzipped, which is what makes
    # streaming them a member at a time worth doing. `r:*` reads a compressed one
    # too, so a mirror that gzips the whole tar costs nothing here.
    with tarfile.open(archive, "r:*") as tar:
        while (member := tar.next()) is not None:
            if not member.isfile():
                continue
            handle = tar.extractfile(member)
            if handle is None:
                continue
            raw = handle.read()
            blob = gzip.decompress(raw) if member.name.endswith(".gz") else raw
            if len(blob) % RECORD_BYTES != 0:
                # Loud, not skipped. A member this does not understand means the
                # archive is not what it is taken to be, and a training set with
                # some games quietly missing has a denominator nobody chose --
                # the stance the Judge takes on a Position it cannot value.
                raise ValueError(
                    f"{archive.name}:{member.name} is {len(blob)} bytes, "
                    f"not a whole number of {RECORD_BYTES}-byte records"
                )
            yield Path(member.name).name.removesuffix(".gz"), blob


if __name__ == "__main__":
    raise SystemExit(main())
