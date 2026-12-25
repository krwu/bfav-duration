import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleCloudflareRequest } from '../cloudflare/index.js';

/**
 * Local dev/preview API middleware.
 *
 * `vite` (and `vite preview`) serve `index.html` for every unknown path, which
 * silently turns `/api/*` into HTML. This middleware runs *before* Vite's
 * internal middlewares and answers every `/api/*` request itself — including a
 * JSON 404 for unknown API paths — so the SPA fallback can never swallow the
 * API. Non-API paths are handed back to Vite untouched.
 *
 * The routing itself is delegated to the Cloudflare Workers entry, which is
 * already runtime-neutral (Web Standard only) and is the strictest router:
 * `/api/*` never falls through to static assets.
 */

export type NextFunction = (err?: unknown) => void;
export type ApiMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: NextFunction,
) => void;

export interface ApiMiddlewareOptions {
  /** Request router; defaults to the Cloudflare Workers entry router. */
  handle?: (request: Request, env: Record<string, unknown>) => Promise<Response>;
  /** Platform env handed to the router (e.g. `RATE_LIMIT_SECRET`). */
  env?: Record<string, unknown>;
}

/**
 * True for `/api` and `/api/...` (trailing slashes and query strings ignored).
 * Paths such as `/apix` or `/src/api.ts` are not API paths.
 */
export function isApiPath(url: string | undefined | null): boolean {
  if (typeof url !== 'string' || url.length === 0) return false;
  const path = url.split('#')[0].split('?')[0];
  const normalized = path.length > 1 ? path.replace(/\/+$/u, '') : path;
  return normalized === '/api' || normalized.startsWith('/api/');
}

/** Node `IncomingMessage` → Web Standard `Request` (headers preserved, no body). */
export function toWebRequest(req: IncomingMessage): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers ?? {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }

  const forwardedProto = headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const protocol = forwardedProto === 'https' ? 'https' : 'http';
  const host = headers.get('host') ?? 'localhost';
  const url = new URL(req.url ?? '/', `${protocol}://${host}`);
  const method = (req.method ?? 'GET').toUpperCase();

  // Every endpoint is GET/OPTIONS only, so no request body is ever forwarded.
  return new Request(url, { method, headers });
}

/** Web Standard `Response` → Node `ServerResponse` (including `set-cookie`). */
export async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;

  const setCookies =
    typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') return;
    res.setHeader(key, value);
  });
  if (setCookies.length > 0) res.setHeader('set-cookie', setCookies);

  const body = response.body ? Buffer.from(await response.arrayBuffer()) : null;
  if (body && body.length > 0) {
    res.end(body);
    return;
  }
  res.end();
}

function internalError(res: ServerResponse, error: unknown): void {
  console.error('[fav-duration] dev API middleware error', String(error));
  const body = JSON.stringify({
    ok: false,
    error: { stage: 'internal', code: 'internal', message: '服务端内部错误' },
  });
  res.statusCode = 500;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(body);
}

/** Connect-compatible middleware answering `/api/*` with JSON. */
export function createApiMiddleware(options: ApiMiddlewareOptions = {}): ApiMiddleware {
  const handle =
    options.handle ??
    ((request: Request, env: Record<string, unknown>) => handleCloudflareRequest(request, env));
  const env = options.env ?? {};

  return function apiMiddleware(req, res, next) {
    if (!isApiPath(req.url)) {
      next();
      return;
    }
    let request: Request;
    try {
      request = toWebRequest(req);
    } catch (error) {
      internalError(res, error);
      return;
    }
    // An API path is always answered here: `next()` would let the SPA
    // fallback answer with index.html.
    handle(request, env)
      .then((response) => writeWebResponse(res, response))
      .catch((error: unknown) => internalError(res, error));
  };
}
