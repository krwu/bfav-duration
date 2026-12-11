import { handlePartDuration } from '../../server/handlers.js';
import { resolveKvRiskBreaker } from '../../server/risk-breaker.js';

/**
 * EdgeOne Makers Cloud Function (Node.js 24) — GET /api/part-duration.
 *
 * `ctx.deps` is an optional offline test seam; the platform never sets it,
 * in which case the real B站 client is constructed by the handler.
 *
 * @param {{request: Request, env?: Record<string, unknown>, deps?: object}} ctx
 * @returns {Promise<Response>}
 */
export async function onRequestGet(ctx) {
  const env = ctx.env;
  return handlePartDuration(ctx.request, {
    riskBreaker: resolveKvRiskBreaker(env),
    env,
    ...ctx.deps,
  });
}
