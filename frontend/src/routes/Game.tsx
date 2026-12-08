/** Placeholder. Issue 10 fills this with the board. */

import { useParams } from "react-router-dom";

export function Game() {
  const { gameId } = useParams();

  return (
    <section className="placeholder">
      <h1>Game</h1>
      <p>No board for {gameId} yet.</p>
    </section>
  );
}
