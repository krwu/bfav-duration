import { handleTicket } from '../../server/handlers.js';

/**
 * EdgeOne Makers Cloud Function (Node.js 24) — GET /api/ticket.
 *
 * `ctx.deps` is an optional offline test seam; the platform never sets it.
 *
 * @param {{request: Request, deps?: object}} ctx
 * @returns {Promise<Response>}
 */
export async function onRequestGet(ctx) {
  return handleTicket(ctx.request, ctx.deps);
}
