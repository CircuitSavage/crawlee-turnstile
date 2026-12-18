import { describe, it, expect } from 'vitest';
import { solveTurnstile, injectTokenInPage, type PageLike } from '../src/solver.js';
import { type FetchLike } from '../src/peak.js';

/**
 * A fake Playwright/Puppeteer page. `evaluate` is dispatched by page function:
 * injectTokenInPage records the token; every other call is a page read
 * (existingToken, then the data-sitekey read, then the recorded-render read),
 * answered from `reads`.
 */
class FakePage implements PageLike {
  injected: string | null = null;
  private reads: (string | null)[];
  constructor(reads: (string | null)[]) {
    this.reads = [...reads];
  }
  url(): string {
    return 'https://protected.example/login';
  }
  async evaluate<R, A>(fn: (a: A) => R, arg: A): Promise<R> {
    if ((fn as unknown) === injectTokenInPage) {
      this.injected = arg as unknown as string;
      return { inputs: 1, fired: 1, widgets: 1 } as unknown as R;
    }
    return (this.reads.shift() ?? null) as unknown as R;
  }
}

function fakeFetch(body: unknown): { fetch: FetchLike; calls: number } {
  const state = { fetch: (async () => {}) as unknown as FetchLike, calls: 0 };
  state.fetch = async () => {
    state.calls++;
    return { status: 200, json: async () => body };
  };
  return state;
}

describe('solveTurnstile', () => {
  it('reuses an already-earned token and never calls Peak', async () => {
    const page = new FakePage(['EARNED_TOKEN']); // existingToken read
    const net = fakeFetch({ success: true, data: { token: 'PAID' } });

    const token = await solveTurnstile(page, { apiKey: 'pk_test', fetchImpl: net.fetch });

    expect(token).toBe('EARNED_TOKEN');
    expect(net.calls).toBe(0); // no paid solve
  });

  it('reads the sitekey, solves via Peak, and injects the token', async () => {
    const page = new FakePage([null, '0xSITEKEY']); // no existing token, then sitekey
    const net = fakeFetch({ success: true, data: { token: 'PAID_TOKEN' } });

    const token = await solveTurnstile(page, { apiKey: 'pk_test', fetchImpl: net.fetch });

    expect(token).toBe('PAID_TOKEN');
    expect(net.calls).toBe(1);
    expect(page.injected).toBe('PAID_TOKEN'); // token written back into the page
  });

  it('throws when no widget is on the page', async () => {
    const page = new FakePage([null, null]); // no existing token, no sitekey
    const net = fakeFetch({ success: true, data: { token: 'x' } });
    await expect(
      solveTurnstile(page, { apiKey: 'pk_test', fetchImpl: net.fetch, sitekeyWait: 0 }),
    ).rejects.toThrow(/no Turnstile widget found on the page after 0 ms/);
    expect(net.calls).toBe(0);
  });
});
