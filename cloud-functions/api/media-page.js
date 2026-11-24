import { handleMediaPage } from '../../server/handlers.js';

/**
 * EdgeOne Makers Cloud Function (Node.js 24) — GET /api/media-page.
 *
 * `ctx.deps` is an optional offline test seam; the platform never sets it,
 * in which case the real B站 client is constructed by the handler.
 *
 * @param {{request: Request, deps?: object}} ctx
 * @returns {Promise<Response>}
 */
export async function onRequestGet(ctx) {
  return handleMediaPage(ctx.request, ctx.deps);
}
