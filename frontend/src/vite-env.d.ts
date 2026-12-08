/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Where the browser reaches the backend. Set per environment — compose
   * passes it in, see the repo-root `.env.example`. Optional: `vite dev` run
   * outside compose has none, so `api/http.ts` carries the default.
   */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
