/** The worker thread's entry, and the one file in this package that is not
 *  TypeScript.
 *
 * A worker thread does not inherit the parent's module loader, so a thread
 * started on `worker.ts` dies with "Unknown file extension .ts" before it has
 * read a **Position**. Nothing in this repo is built — `tsx` strips types at
 * load and there is no `dist` (`bot/README.md`) — so the thread registers the
 * same loader for itself and then hands over.
 *
 * Plain `.mjs` because it has to load before there is anything to load it with.
 * `tsx` is a dev dependency and this is the one place it is imported rather
 * than run: a plain `npm install` has it, and nothing else in the package needs
 * anything from npm at all.
 */

import { register } from "tsx/esm/api";

register();

await import("./worker.ts");
