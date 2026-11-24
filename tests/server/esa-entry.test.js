import { describe, it, expect, vi } from 'vitest';
import esa, { handleEsaRequest } from '../../esa/index.js';

vi.spyOn(console, 'error').mockImplementation(() => {});

const request = (path, init = {}) => new Request(`https://example.com${path}`, init);

describe('ESA Node 24 entry', () => {
  it('exposes a fetch handler', () => {
    expect(typeof esa.fetch).toBe('function');
  });

  it('rejects non-GET with 405', async () => {
    const res = await handleEsaRequest(request('/api/folders?mid=1', { method: 'POST' }));
    expect(res.status).toBe(405);
  });

  it('returns 404 for unknown paths including /api/summary', async () => {
    expect((await handleEsaRequest(request('/api/summary?mediaId=1'))).status).toBe(404);
    expect((await handleEsaRequest(request('/'))).status).toBe(404);
  });

  it('routes /api/folders and validates input without a network call', async () => {
    const res = await handleEsaRequest(request('/api/folders'));
    expect(res.status).toBe(400);
  });

  it('routes /api/media-page and /api/part-duration', async () => {
    expect((await handleEsaRequest(request('/api/media-page'))).status).toBe(400);
    expect((await handleEsaRequest(request('/api/part-duration'))).status).toBe(400);
    expect((await handleEsaRequest(request('/api/part-duration?bvid=abc'))).status).toBe(400);
  });
});
