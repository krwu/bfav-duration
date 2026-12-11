import { handleTicket } from '../../server/handlers.js';
import { resolveKvRiskBreaker } from '../../server/risk-breaker.js';

/**
 * EdgeOne Makers Cloud Function (Node.js 24) — GET /api/ticket.
 *
 * `ctx.deps` is an optional offline test seam; the platform never sets it.
 *
 * @param {{request: Request, env?: Record<string, unknown>, deps?: object}} ctx
 * @returns {Promise<Response>}
 */
export async function onRequestGet(ctx) {
  const env = ctx.env;
  return handleTicket(ctx.request, {
    riskBreaker: resolveKvRiskBreaker(env),
    env,
    ...ctx.deps,
  });
}
