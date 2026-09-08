<a href="https://peak.fo/?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile">
  <img src="https://raw.githubusercontent.com/CircuitSavage/crawlee-turnstile/main/assets/peak-banner.png" alt="Peak — solve Cloudflare Turnstile and the 5s challenge in about a second" width="100%">
</a>

# crawlee-turnstile

Clear the Cloudflare Turnstile wall from inside a [Crawlee](https://github.com/apify/crawlee) `requestHandler`. It reads the sitekey off the page, gets a token from [Peak](https://peak.fo/?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile), writes it into `cf-turnstile-response`, and fires the widget callback so your submit or navigation goes through. Works in `PlaywrightCrawler` and `PuppeteerCrawler`.

```ts
import { PlaywrightCrawler } from 'crawlee';
import { solveTurnstileInContext } from 'crawlee-turnstile';

const crawler = new PlaywrightCrawler({
  async requestHandler(ctx) {
    await solveTurnstileInContext(ctx);   // clears the wall
    const html = await ctx.page.content(); // then keep scraping
  },
});
```

## Why this exists

Crawlee is built to keep a queue moving. One request that lands on a Turnstile widget stops that: the page renders, the widget spins on "Verifying...", and your `requestHandler` scrapes an interstitial instead of the content. Retrying the same request through the same IP hits the same wall, because the token you need is minted by Cloudflare's risk engine, not by loading the page again.

Turnstile weighs the IP and the session history, not a checkbox. A headless crawler on a datacenter IP with no trusted past is exactly the profile it holds. So this package reads the sitekey, sends it to Peak, and injects the token Cloudflare's `siteverify` will accept — inline, without leaving your handler. When the browser earns a token on its own, it reuses that one instead of paying for a solve.

## Install

```bash
npm i crawlee-turnstile
```

Bring your own browser stack — the same one your crawler already uses:

```bash
npm i crawlee playwright        # for PlaywrightCrawler
npx playwright install chromium
```

The package has no runtime dependencies. `fetch` is built into Node 18+, and it drives the `page` Crawlee hands your handler, so it stays out of your dependency tree. `crawlee` is an optional peer — you already have it.

## Quickstart

```ts
import { PlaywrightCrawler } from 'crawlee';
import { solveTurnstileInContext } from 'crawlee-turnstile';

const crawler = new PlaywrightCrawler({
  async requestHandler({ page, request, log }) {
    await page.waitForTimeout(2500); // let the widget render / self-pass

    // Reuses an already-earned token, otherwise reads the sitekey,
    // solves via Peak, and injects it. URL + proxy come from the context.
    await solveTurnstileInContext({ page, request });

    await page.click('button[type=submit]').catch(() => {});
    await page.waitForLoadState('networkidle');
    log.info(await page.title());
  },
});

await crawler.run(['https://protected.example/login']);
```

Set the key once in the environment and the helper reads it:

```bash
export PEAK_API_KEY=pk_your_api_key   # Windows: set PEAK_API_KEY=pk_your_api_key
```

A full runnable script is in [`examples/playwright-crawler.ts`](./examples/playwright-crawler.ts).

### Wrap the whole handler

If every request in a crawl sits behind the same wall, wrap the handler once and let it solve before your code runs:

```ts
import { withTurnstile } from 'crawlee-turnstile';

const crawler = new PlaywrightCrawler({
  requestHandler: withTurnstile(async ({ page }) => {
    // reaches here already past Turnstile
    await page.click('a.next');
  }),
});
```

By default a failed solve is logged through `ctx.log` and swallowed, so one blocked page does not kill the crawl. Pass `{ throwOnError: true }` to surface it and let Crawlee's retry logic take over.

### PuppeteerCrawler

Same import, same call — the injection runs through `page.evaluate`, which Puppeteer speaks too:

```ts
import { PuppeteerCrawler } from 'crawlee';
import { solveTurnstileInContext } from 'crawlee-turnstile';

new PuppeteerCrawler({
  async requestHandler(ctx) {
    await solveTurnstileInContext(ctx);
  },
});
```

### Just the page, no context

If you are not using the full context (a raw Playwright/Puppeteer page, a hook), call `solveTurnstile` directly:

```ts
import { solveTurnstile } from 'crawlee-turnstile';

const token = await solveTurnstile(page, { url: page.url() });
```

## Native pass vs. an API solve

Crawlee and Peak cover different failure modes. Use them together.

- **Let the crawler try first.** A `PlaywrightCrawler` on a residential or ISP proxy, with a real locale and a rendered browser, clears most non-interactive widgets with no solve at all. `solveTurnstileInContext` returns that free token when the response field is already filled.
- **Solve through Peak when it stalls.** Datacenter egress, a high-risk sitekey, or an aggressive site holds the widget open no matter how clean the browser is. That is Peak's job: it returns a token minted against the sitekey, independent of your browser session.
- **Match the egress.** When Crawlee routes through a `ProxyConfiguration`, `solveTurnstileInContext` reads `ctx.proxyInfo` and hands Peak the same proxy, so the token is solved from the IP it will be replayed from. A token minted on one network and used from another is more likely to be rejected server-side.

## What it does not do

- **Not the full-page interstitial.** The Cloudflare "Just a moment" page that gates a whole domain and sets `cf_clearance` is a different challenge from an embedded Turnstile widget. This package handles the widget — the one that renders a `cf-turnstile` element and a `cf-turnstile-response` field. For the interstitial, Peak has a separate `cloudflare5stask`; see the [docs](https://peak.fo/docs/turnstile?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile).
- **Not reCAPTCHA or hCaptcha.** Turnstile only.
- **No magic on a banned IP.** If the target has already blocked your IP range, get a better egress first. A valid token on a burned network still gets refused.

## API

### `solveTurnstileInContext(ctx, opts?)`

Solve from inside a Crawlee `requestHandler`. Reads the page URL from `ctx.request.loadedUrl` (falling back to `ctx.request.url`, then `page.url()`) and the proxy from `ctx.proxyInfo`. Returns the token. `opts` accepts everything `solveTurnstile` does, plus a `url` override.

### `withTurnstile(requestHandler, opts?)`

Wrap a `requestHandler` so Turnstile is solved before it runs. Returns a handler with the same signature. `opts.throwOnError` (default `false`) decides whether a solve failure kills the request (letting Crawlee retry) or is logged and skipped.

### `solveTurnstile(page, opts?)`

The core call for a raw Playwright or Puppeteer `page`. Reuses an earned token if present, else reads the sitekey, solves via Peak, and injects the token. Returns the token.

- `apiKey` — Peak key (`pk_...`). Falls back to `PEAK_API_KEY`.
- `url` — page URL the token is minted against. Defaults to `page.url()`.
- `proxy` — proxy handed to Peak, e.g. `http://user:pass@host:port`. Use the browser's egress.
- `sitekey` — skip the DOM read and solve this sitekey.
- `selector` — widget selector. Defaults to `.cf-turnstile`.
- `useExisting` — if `true` (default), return a token the browser already earned instead of paying.

### `readSitekey(page)` · `existingToken(page)` · `injectToken(page, token)`

The building blocks: read the sitekey (from `.cf-turnstile[data-sitekey]`, any `[data-sitekey]`, or the `challenges.cloudflare.com` iframe `src`); read a token the browser already earned; write a token into the response field(s) and fire the widget callback.

### `solveWithPeak(opts)`

The raw Peak call with no page involved. Returns the token string or throws `PeakError`.

## How it works

1. If `useExisting`, read `cf-turnstile-response`; a filled field means the browser already passed, so return that token and skip the solve.
2. Read the sitekey from the widget, or scrape it from the Cloudflare iframe `src` when the widget rendered implicitly.
3. Call Peak `POST https://api.peak.fo/solve` with `task_type: "turnstiletask"`, the `sitekey`, `url`, and your optional `proxy`, over the `X-API-Key` header. Peak returns `{"success": true, "data": {"token": "..."}}`.
4. Inject the token into every `cf-turnstile-response` field (creating a hidden input if the widget has not rendered one) and invoke the widget's `data-callback`, so the host page's success handler runs and the crawl continues.

## Powered by Peak

This uses [Peak](https://peak.fo/?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile), a Cloudflare specialist that returns a Turnstile token in about a second.

- **$0.90 per 1,000** successful Turnstile solves, down to **$0.35 at volume**.
- **Pay only for successes** — a failed solve is not billed.
- **About 1,000 free solves** to start, no card.

→ [Get a free API key](https://peak.fo/?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile) · [Turnstile docs](https://peak.fo/docs/turnstile?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile)

## Other Peak wrappers

Same solve, wired into other stacks:

- [puppeteer-extra-plugin-turnstile](https://github.com/CircuitSavage/puppeteer-extra-plugin-turnstile) — a `puppeteer-extra` plugin.
- [playwright-turnstile](https://github.com/CircuitSavage/playwright-turnstile) — token injection for Playwright.
- [selenium-turnstile](https://github.com/CircuitSavage/selenium-turnstile) — a valid token in Selenium, no physical click.
- [scrapy-turnstile](https://github.com/CircuitSavage/scrapy-turnstile) — Scrapy middleware that keeps blocked spiders running.
- [camoufox-turnstile](https://github.com/CircuitSavage/camoufox-turnstile) — Turnstile in Camoufox (anti-detect Firefox).
- [scrapling-turnstile](https://github.com/CircuitSavage/scrapling-turnstile) — Turnstile in Scrapling's `StealthyFetcher`.
- [turnstile-curl](https://github.com/CircuitSavage/turnstile-curl) — solve from `curl_cffi`, no browser.
- [cloudscraper-turnstile](https://github.com/CircuitSavage/cloudscraper-turnstile) — a `cloudscraper` drop-in.

More on the list: [awesome-turnstile-solvers](https://github.com/CircuitSavage/awesome-turnstile-solvers).

## Legitimate use

Built for automation, QA, and scraping public data. Respect each site's Terms of Service and `robots.txt`, and don't point it at credential-stuffing or other abuse. How you use it is on you.

## License

MIT — see [LICENSE](./LICENSE).
