import { describe, it, expect } from 'vitest';
import { solveTurnstile, type PageLike } from '../src/solver.js';
import { type FetchLike } from '../src/peak.js';

/**
 * A fake Playwright/Puppeteer page. `evaluate` is dispatched by argument:
 * a string arg is an injectToken call (recorded); an undefined arg is a
 * page read (existingToken then readSitekey), answered from `reads`.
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
  async $eval<R>(): Promise<R> {
    throw new Error('not used');
  }
  async evaluate<R, A>(_fn: (a: A) => R, arg: A): Promise<R> {
    if (typeof arg === 'string') {
      this.injected = arg;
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
      solveTurnstile(page, { apiKey: 'pk_test', fetchImpl: net.fetch }),
    ).rejects.toThrow(/no Turnstile widget/);
  });
});
