import { solveTurnstile, type PageLike, type SolveTurnstileOptions } from './solver.js';

/**
 * The slice of a Crawlee `PlaywrightCrawler` / `PuppeteerCrawler`
 * `requestHandler` context this package reads. Typed structurally so the
 * package depends on neither `crawlee` nor a browser library at runtime — your
 * real handler still receives the full Crawlee context.
 */
export interface CrawleeContextLike {
  page: PageLike;
  request?: { url?: string; loadedUrl?: string };
  proxyInfo?: { url?: string };
  log?: { debug?: (msg: string) => void; warning?: (msg: string) => void };
}

/** Options for the context-aware helpers. `url` and `proxy` are auto-derived. */
export type ContextSolveOptions = Omit<SolveTurnstileOptions, 'url'> & {
  /** Override the auto-derived page URL. */
  url?: string;
};

/**
 * Solve Turnstile from inside a Crawlee `requestHandler`, pulling the page URL
 * from `request.loadedUrl` and the proxy from `proxyInfo` automatically.
 *
 * ```ts
 * const crawler = new PlaywrightCrawler({
 *   async requestHandler(ctx) {
 *     await solveTurnstileInContext(ctx);   // clears the wall
 *     const title = await ctx.page.title(); // then keep scraping
 *   },
 * });
 * ```
 */
export async function solveTurnstileInContext(
  ctx: CrawleeContextLike,
  opts: ContextSolveOptions = {},
): Promise<string> {
  const url = opts.url ?? ctx.request?.loadedUrl ?? ctx.request?.url ?? ctx.page.url();
  // If Crawlee is routing through a proxy, mint the token from the same egress.
  const proxy = opts.proxy ?? ctx.proxyInfo?.url;
  return solveTurnstile(ctx.page, { ...opts, url, proxy });
}

/**
 * Wrap a Crawlee `requestHandler` so every request clears Turnstile before your
 * handler runs. Returns a new handler with the same signature — hand it straight
 * to `new PlaywrightCrawler({ requestHandler: withTurnstile(myHandler) })`.
 *
 * By default a failed solve is swallowed (logged via `ctx.log`) so a single
 * blocked page does not kill the crawl; pass `throwOnError: true` to surface it
 * and let Crawlee retry the request.
 */
export function withTurnstile<Ctx extends CrawleeContextLike>(
  requestHandler: (ctx: Ctx) => Promise<void> | void,
  opts: ContextSolveOptions & { throwOnError?: boolean } = {},
): (ctx: Ctx) => Promise<void> {
  const { throwOnError = false, ...solveOpts } = opts;
  return async (ctx: Ctx): Promise<void> => {
    try {
      await solveTurnstileInContext(ctx, solveOpts);
    } catch (err) {
      if (throwOnError) throw err;
      const message = err instanceof Error ? err.message : String(err);
      ctx.log?.warning?.(`[turnstile] solve skipped: ${message}`);
    }
    await requestHandler(ctx);
  };
}
