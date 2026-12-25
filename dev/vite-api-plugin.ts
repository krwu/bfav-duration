import type { Plugin } from 'vite';
import { createApiMiddleware, type ApiMiddleware } from './api-middleware';

export interface ApiDevPluginOptions {
  /** Pre-built middleware (test seam); defaults to the real API router. */
  middleware?: ApiMiddleware;
}

/**
 * Vite plugin that serves `/api/*` from the real server handlers during
 * `vite` (dev) and `vite preview`, so local preview never answers an API path
 * with the SPA's index.html.
 */
export function apiDevPlugin(options: ApiDevPluginOptions = {}): Plugin {
  const middleware =
    options.middleware ??
    createApiMiddleware({
      env: process.env.RATE_LIMIT_SECRET
        ? { RATE_LIMIT_SECRET: process.env.RATE_LIMIT_SECRET }
        : {},
    });

  return {
    name: 'fav-duration:api-dev',
    // Hooks run before Vite installs its internal middlewares, so `/api/*` is
    // intercepted before the SPA fallback can answer with index.html.
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
