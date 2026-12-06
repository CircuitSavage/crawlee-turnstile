import { describe, it, expect } from 'vitest';
import { solveWithPeak, PeakError, type FetchLike } from '../src/peak.js';

/** Build a fake fetch that captures the request and returns a canned body. */
function fakeFetch(status: number, body: unknown): { fetch: FetchLike; calls: any[] } {
  const calls: any[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return { status, json: async () => body };
  };
  return { fetch, calls };
}

describe('solveWithPeak', () => {
  it('posts the documented contract and returns the token', async () => {
    const { fetch, calls } = fakeFetch(200, { success: true, data: { token: 'TOK_123' } });

    const token = await solveWithPeak({
      apiKey: 'pk_test',
      sitekey: '0xAAA',
      url: 'https://protected.example/login',
      fetchImpl: fetch,
    });

    expect(token).toBe('TOK_123');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.peak.fo/solve');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers['X-API-Key']).toBe('pk_test');
    expect(calls[0].init.headers['Content-Type']).toBe('application/json');
    const sent = JSON.parse(calls[0].init.body);
    expect(sent).toEqual({
      task_type: 'turnstiletaskproxyless',
      sitekey: '0xAAA',
      url: 'https://protected.example/login',
    });
  });

  it('includes the proxy only when supplied', async () => {
    const { fetch, calls } = fakeFetch(200, { success: true, data: { token: 'T' } });
    await solveWithPeak({
      apiKey: 'pk_test',
      sitekey: '0xAAA',
      url: 'https://x.example',
      proxy: 'http://user:pass@host:8080',
      fetchImpl: fetch,
    });
    expect(JSON.parse(calls[0].init.body).proxy).toBe('http://user:pass@host:8080');
    expect(JSON.parse(calls[0].init.body).task_type).toBe('turnstiletask');
  });

  it('throws PeakError when the API reports failure', async () => {
    const { fetch } = fakeFetch(200, { success: false, error: 'insufficient_balance' });
    await expect(
      solveWithPeak({ apiKey: 'pk_test', sitekey: '0xAAA', url: 'https://x.example', fetchImpl: fetch }),
    ).rejects.toThrow(/insufficient_balance/);
  });

  it('validates required fields before calling out', async () => {
    const { fetch, calls } = fakeFetch(200, { success: true, data: { token: 'T' } });
    await expect(
      // @ts-expect-error deliberately missing sitekey
      solveWithPeak({ apiKey: 'pk_test', url: 'https://x.example', fetchImpl: fetch }),
    ).rejects.toBeInstanceOf(PeakError);
    expect(calls).toHaveLength(0);
  });
});
