import { handleSpeed } from '../../server/handlers.js';

/**
 * EdgeOne Makers Cloud Function (Node.js 24) — GET /api/speed.
 * Public probe: any origin, explicit no-cache, no ticket.
 *
 * @param {{request: Request}} ctx
 * @returns {Promise<Response>}
 */
export async function onRequestGet(ctx) {
  return handleSpeed(ctx.request);
}

/** @param {{request: Request}} ctx @returns {Promise<Response>} */
export async function onRequestOptions(ctx) {
  return handleSpeed(ctx.request);
}
