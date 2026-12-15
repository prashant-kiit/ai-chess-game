/** The board, and the two Players' one Position.
 *
 * Everything that arrives over the socket is handled in `store/game.ts`, which
 * lives as long as the connection does — a Game's news reaches a Player who is
 * standing in the lobby too. This file owns only what the screen itself knows:
 * which square is selected, which piece a promoting pawn is about to become,
 * and whether a Resignation has been confirmed.
 *
 * `chess.js` is behind `../position` and is not an authority. It highlights
 * destinations and paints a Move early so that neither costs a round trip; the
 * Position the server holds overrules it every time, with no merge logic —
 * ADR-0002.
 */

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Chessboard, type ChessboardOptions } from "react-chessboard";
import { Link, Navigate, useParams } from "react-router-dom";

import type { Colour, GameResult, GameStateData, Termination } from "../api/ws";
import { Clock } from "../components/Clock";
import { asSquare, destinationsFrom, inCheck, sideToMove, type Square } from "../position";
import { useAuthStore } from "../store/auth";
import { useAuthority, useGameStore, usePaintedFen } from "../store/game";

/** A pawn on the last rank, waiting to be told what it becomes.
 *
 * Held rather than sent: the Move is five characters of UCI and the fifth is
 * the User's to choose, so nothing goes out and nothing is painted until they
 * have chosen.
 */
type Promoting = { from: Square; to: Square };

/** What a pawn may promote to, in the order a piece dialog offers it. */
const PROMOTIONS = [
  { piece: "q", label: "Queen", glyphs: { white: "♕", black: "♛" } },
  { piece: "r", label: "Rook", glyphs: { white: "♖", black: "♜" } },
  { piece: "b", label: "Bishop", glyphs: { white: "♗", black: "♝" } },
  { piece: "n", label: "Knight", glyphs: { white: "♘", black: "♞" } },
] as const;

/** How a Game ended, in words. Keyed by every Termination so a new one cannot
 *  be left without any. */
const TERMINATIONS: Record<Termination, string> = {
  checkmate: "checkmate",
  stalemate: "stalemate",
  resignation: "resignation",
  // Never read: a Timeout is announced by whose Clock ran out, not as
  // "you won by timeout" — see `describeResult`. Here so that the record goes
  // on covering every Termination.
  timeout: "time",
  insufficient_material: "insufficient material",
  fifty_move: "the fifty-move rule",
};

const SELECTED_STYLE: CSSProperties = {
  boxShadow: "inset 0 0 0 4px var(--accent)",
};

/** A quiet dot on a square the selected piece may move to.
 *
 * Board ink rather than a palette token: these sit on the board's own two
 * colours, which are `react-chessboard`'s and not this app's.
 */
const DESTINATION_STYLE: CSSProperties = {
  background: "radial-gradient(circle, rgb(20 22 26 / 35%) 20%, transparent 22%)",
};

/** A ring, not a dot, where arriving takes a piece — the dot would sit under
 *  the piece already standing there and be invisible. */
const CAPTURE_STYLE: CSSProperties = {
  boxShadow: "inset 0 0 0 4px rgb(20 22 26 / 35%)",
};

export function Game() {
  const { gameId } = useParams();
  const game = useAuthority();
  const hydrating = useGameStore((state) => state.hydrating);
  const hydrate = useGameStore((state) => state.hydrate);
  const [answered, setAnswered] = useState(false);

  useEffect(() => {
    // On mount, because nothing else would: the server pushes `game:state` on
    // a handshake, and walking into a Game it has already created — the Invite
    // just Accepted, or the way back in from the lobby — is not one.
    void hydrate().then((asked) => {
      // Only a server that answered gets to settle this. A request that failed
      // proves nothing, and treating it as "no Game" would throw a Player out
      // of a Game they are in the middle of.
      if (asked) setAnswered(true);
    });
  }, [hydrate]);

  if (game === null || game.game_id !== gameId) {
    // Not a Game of mine, so there is nothing here to show: spectating is out
    // of scope. Decided only once our own request has been answered and no
    // other is still out — sooner would bounce a Player straight out of the
    // Game they Accepted an Invite for a moment ago.
    if (answered && !hydrating) return <Navigate to="/lobby" replace />;
    return (
      <p className="game-waiting" role="status">
        Loading the board…
      </p>
    );
  }

  // Keyed on the Game, so a different one starts clean: nothing selected, and
  // no promotion half-chosen.
  return <GameScreen key={game.game_id} game={game} />;
}

type GameScreenProps = { game: GameStateData };

function GameScreen({ game }: GameScreenProps) {
  const painted = usePaintedFen();
  const move = useGameStore((state) => state.move);
  const resign = useGameStore((state) => state.resign);
  const me = useAuthStore((state) => state.user);

  const [selected, setSelected] = useState<Square | null>(null);
  const [promoting, setPromoting] = useState<Promoting | null>(null);

  // The painted Move if there is one, else the Position the server holds. The
  // two are never merged, so this is a choice between them and nothing more.
  const fen = painted ?? game.fen;
  const frozen = game.status === "finished";
  const myTurn = !frozen && sideToMove(fen) === game.colour;
  // Read off the painted Position too, so a Player's own Clock stops the
  // instant they move rather than when the ack comes back. The numbers are
  // still the server's; only which of them is draining is read from here.
  const mine = game.colour === "white" ? game.white_ms : game.black_ms;
  const theirs = game.colour === "white" ? game.black_ms : game.white_ms;
  // A Move already in flight blocks further input: two optimistic Moves cannot
  // be rolled back independently, so the second must not be made.
  const canMove = myTurn && painted === null && promoting === null;

  const squareStyles = useMemo(() => {
    if (selected === null || !canMove) return {};
    const styles: Record<string, CSSProperties> = { [selected]: SELECTED_STYLE };
    for (const destination of destinationsFrom(fen, selected)) {
      styles[destination.square] = destination.captures ? CAPTURE_STYLE : DESTINATION_STYLE;
    }
    return styles;
  }, [canMove, fen, selected]);

  /** Play `from` → `to`, asking first if it is a promotion.
   *
   * Reports whether the Move was painted, which is also the board's answer to
   * whether it may leave the piece where it was dropped.
   */
  function tryToPlay(from: Square, to: Square): boolean {
    setSelected(null);
    const destination = destinationsFrom(fen, from).find((candidate) => candidate.square === to);
    if (destination === undefined) return false;
    if (destination.promotes) {
      setPromoting({ from, to });
      return false;
    }
    return move(`${from}${to}`);
  }

  const options: ChessboardOptions = {
    id: "game-board",
    position: fen,
    // Your own Colour at the bottom, always.
    boardOrientation: game.colour,
    // Covers the frozen board of a Finished Game, the Opponent's Turn, and a
    // Move of ours still in flight.
    allowDragging: canMove,
    allowDrawingArrows: false,
    squareStyles,
    // Your own pieces only. `destinationsFrom` would refuse an Opponent's
    // anyway — `chess.js` answers only for the side to move — but a piece that
    // cannot be picked up says so more plainly than one that snaps back.
    canDragPiece: ({ piece }) => isMine(piece.pieceType, game.colour),
    onPieceDrag: ({ square }) => {
      setSelected(asSquare(square));
    },
    onPieceDragCancel: () => {
      setSelected(null);
    },
    onPieceDrop: ({ sourceSquare, targetSquare }) => {
      const from = asSquare(sourceSquare);
      const to = asSquare(targetSquare);
      if (!canMove || from === null || to === null) {
        setSelected(null);
        return false;
      }
      return tryToPlay(from, to);
    },
    onSquareClick: ({ piece, square }) => {
      const clicked = asSquare(square);
      if (!canMove || clicked === null) return;
      // Clicking is how a piece is selected, which is what the destination
      // highlights hang off; a click on one of those destinations then plays
      // the Move, rather than making the User drag to a square already lit up.
      if (selected !== null && selected !== clicked && tryToPlay(selected, clicked)) return;
      const selectable = piece !== null && isMine(piece.pieceType, game.colour);
      setSelected(selectable && clicked !== selected ? clicked : null);
    },
  };

  return (
    <section className="game">
      <header className="game-header">
        <div className="game-players">
          <span className="game-player">
            {me?.username ?? "You"} <span className="game-colour">({game.colour})</span>
            <Clock ms={mine} reading={game.now} running={myTurn} label="Your clock" />
          </span>
          <span className="game-versus">vs</span>
          <span className="game-player">
            {game.opponent.username}
            <Clock
              ms={theirs}
              reading={game.now}
              running={!frozen && !myTurn}
              label={`${game.opponent.username}'s clock`}
            />
          </span>
        </div>

        {!frozen && (
          <div className="game-whose-turn">
            <span className="game-turn" role="status">
              {myTurn ? "Your move" : `${game.opponent.username}'s move`}
            </span>
            {/* The side to move is the side in check, so this needs no Colour
                and reads the same on both Players' screens. */}
            {inCheck(fen) && <span className="game-check">Check</span>}
          </div>
        )}

        {!frozen && <ResignButton onResign={resign} />}
      </header>

      {/* A banner and nothing more — ADR-0007. The Game stays In Progress, no
          clock is running and nothing is forfeited. */}
      {!frozen && !game.opponent_online && (
        <p className="game-banner" role="status">
          {game.opponent.username} is offline. The game is waiting for them.
        </p>
      )}

      {/* `data-fen` is the one fact rendered for a Bot rather than a person
          (ADR-0013). It is the painted Position — what is on the screen — so a
          Bot reading it and a User reading the board are told the same thing. */}
      <div className="game-board" data-fen={fen}>
        <Chessboard options={options} />

        {promoting !== null && (
          <div className="promotion" role="dialog" aria-modal="true" aria-label="Promote to">
            <p className="promotion-prompt">Promote to</p>
            <div className="promotion-pieces">
              {PROMOTIONS.map(({ piece, label, glyphs }) => (
                <button
                  key={piece}
                  type="button"
                  className="promotion-piece"
                  onClick={() => {
                    setPromoting(null);
                    // Five-character UCI: the square pair plus the piece.
                    move(`${promoting.from}${promoting.to}${piece}`);
                  }}
                >
                  <span className="promotion-glyph" aria-hidden="true">
                    {glyphs[game.colour]}
                  </span>
                  {label}
                </button>
              ))}
            </div>
            {/* A way out, or a mis-dropped pawn would trap the board: the
                dialog blocks every other input while it is up. */}
            <button
              type="button"
              className="button-quiet"
              onClick={() => {
                setPromoting(null);
              }}
            >
              Cancel
            </button>
          </div>
        )}
      </div>

      {frozen && (
        <div className="game-ending" role="status">
          <p className="game-result">
            {describeResult(game.result, game.termination, game.colour, game.opponent.username)}
          </p>
          {/* No rematch: `spec.md#scope` puts it out of scope, and a Game is
              brought into being by an Invite and nothing else (ADR-0006). */}
          <Link to="/lobby" className="button-primary">
            Back to lobby
          </Link>
        </div>
      )}
    </section>
  );
}

type ResignButtonProps = { onResign: () => void };

/** Resign, behind a confirmation.
 *
 * Two presses rather than one: a Resignation is the only way a Player leaves a
 * Game early and it cannot be taken back, so a mis-click must not end a Game.
 */
function ResignButton({ onResign }: ResignButtonProps) {
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <button
        type="button"
        className="button-quiet"
        onClick={() => {
          setConfirming(true);
        }}
      >
        Resign
      </button>
    );
  }

  return (
    <div className="game-confirm">
      <span>Resign this game?</span>
      <button type="button" className="button-primary button-small" onClick={onResign}>
        Resign
      </button>
      <button
        type="button"
        className="button-quiet"
        onClick={() => {
          setConfirming(false);
        }}
      >
        Keep playing
      </button>
    </div>
  );
}

/** Whether a `react-chessboard` piece type — `wP`, `bN` — is this Player's. */
function isMine(pieceType: string, colour: Colour): boolean {
  return pieceType.startsWith(colour === "white" ? "w" : "b");
}

/** The Result and its Termination, in this Player's own terms.
 *
 * Both are nullable because `GameStateData` carries them for a Game In
 * Progress too, where they are absent. The server writes Status, Result and
 * Termination together, so a Finished Game always has all three.
 */
function describeResult(
  result: GameResult | null,
  termination: Termination | null,
  colour: Colour,
  opponent: string,
): string {
  if (result === null || termination === null) return "The game is over.";
  const won = result === (colour === "white" ? "white_won" : "black_won");
  // A Timeout is named by whose Clock emptied rather than by what it cost
  // them: "you won by time" reads as though winning were the Termination.
  if (termination === "timeout") {
    return won ? `${opponent} ran out of time` : "You ran out of time";
  }
  const by = TERMINATIONS[termination];
  if (result === "draw") return `Draw by ${by}`;
  return won ? `You won by ${by}` : `You lost by ${by}`;
}
