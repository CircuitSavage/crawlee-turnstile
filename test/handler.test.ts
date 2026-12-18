import { describe, it, expect } from 'vitest';
import { solveTurnstileInContext, withTurnstile, type CrawleeContextLike } from '../src/handler.js';
import { injectTokenInPage, type PageLike } from '../src/solver.js';

/** Page that always reports an already-earned token, so no network is needed. */
function earnedPage(url: string): PageLike {
  return {
    url: () => url,
    async evaluate<R, A>(fn: (a: A) => R, _arg: A): Promise<R> {
      if ((fn as unknown) === injectTokenInPage) return { inputs: 1, fired: 1, widgets: 1 } as unknown as R;
      return 'EARNED' as unknown as R; // existingToken
    },
  };
}

describe('solveTurnstileInContext', () => {
  it('derives the URL from request.loadedUrl', async () => {
    const ctx: CrawleeContextLike = {
      page: earnedPage('about:blank'),
      request: { url: 'https://x.example/a', loadedUrl: 'https://x.example/b' },
    };
    const token = await solveTurnstileInContext(ctx);
    expect(token).toBe('EARNED');
  });
});

describe('withTurnstile', () => {
  it('solves first, then runs the wrapped handler', async () => {
    const order: string[] = [];
    const ctx: CrawleeContextLike = {
      page: earnedPage('https://x.example'),
      request: { url: 'https://x.example', loadedUrl: 'https://x.example' },
    };
    const wrapped = withTurnstile((c) => {
      order.push('handler');
      expect(c).toBe(ctx);
    });
    await wrapped(ctx);
    expect(order).toEqual(['handler']);
  });

  it('swallows a solve failure by default and still runs the handler', async () => {
    let ran = false;
    const failingPage: PageLike = {
      url: () => 'https://x.example',
      async evaluate<R, A>(fn: (a: A) => R, _arg: A): Promise<R> {
        void fn;
        return null as unknown as R; // no existing token, no sitekey -> throws
      },
    };
    const logs: string[] = [];
    const ctx: CrawleeContextLike = {
      page: failingPage,
      request: { url: 'https://x.example' },
      log: { warning: (m) => logs.push(m) },
    };
    const wrapped = withTurnstile(
      () => {
        ran = true;
      },
      { apiKey: 'pk_test', sitekeyWait: 0 },
    );
    await wrapped(ctx);
    expect(ran).toBe(true);
    expect(logs.join(' ')).toMatch(/solve skipped/);
  });

  it('rethrows when throwOnError is set (so Crawlee can retry)', async () => {
    const failingPage: PageLike = {
      url: () => 'https://x.example',
      async evaluate<R, A>(fn: (a: A) => R, _arg: A): Promise<R> {
        void fn;
        return null as unknown as R;
      },
    };
    const ctx: CrawleeContextLike = { page: failingPage, request: { url: 'https://x.example' } };
    const wrapped = withTurnstile(() => {}, { throwOnError: true, apiKey: 'pk_test', sitekeyWait: 0 });
    await expect(wrapped(ctx)).rejects.toThrow();
  });
});
