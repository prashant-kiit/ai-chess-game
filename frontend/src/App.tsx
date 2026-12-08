import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";

import { AppShell } from "./components/AppShell";
import { Game } from "./routes/Game";
import { Lobby } from "./routes/Lobby";
import { Login } from "./routes/Login";
import { Signup } from "./routes/Signup";
import { RedirectIfAuthed, RequireAuth } from "./routes/guards";
import "./App.css";

function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<RedirectIfAuthed />}>
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<Signup />} />
        </Route>

        <Route element={<RequireAuth />}>
          <Route element={<AppShell />}>
            <Route path="/lobby" element={<Lobby />} />
            <Route path="/game/:gameId" element={<Game />} />
          </Route>
        </Route>

        {/* Anything else aims at the lobby; the guard sends you on to /login
            if you hold no token. */}
        <Route path="*" element={<Navigate to="/lobby" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
