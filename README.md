<a href="https://peak.fo/?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile">
  <img src="https://raw.githubusercontent.com/CircuitSavage/crawlee-turnstile/main/assets/peak-banner.png" alt="Peak: a solver API for Cloudflare Turnstile and the 5-second challenge" width="100%">
</a>

# crawlee-turnstile

Clear the Cloudflare Turnstile wall from inside a [Crawlee](https://github.com/apify/crawlee) `requestHandler`. It reads the sitekey off the page, gets a token from [Peak](https://peak.fo/?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile), writes it into `cf-turnstile-response`, and fires the widget callback so your submit or navigation goes through. Works in `PlaywrightCrawler` and `PuppeteerCrawler`, on `data-sitekey` markup and on widgets a site draws with `turnstile.render()`.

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

Turnstile weighs the IP and the session history, not a checkbox. A headless crawler on a datacenter IP with no trusted past is the profile it holds. So this package reads the sitekey, sends it to Peak, and injects the token inside your handler. When the browser earns a token on its own, it reuses that one instead of paying for a solve.

## Install

```bash
npm i github:CircuitSavage/crawlee-turnstile
```

The package is not on the npm registry yet, so `npm i crawlee-turnstile` returns a 404. The GitHub install compiles the TypeScript on your machine during `npm install`.

Use 1.1.0 or later. 1.0.2 finds no widget on pages that call `turnstile.render()`, and versions before it fail on every solve made without a proxy (see Troubleshooting). Re-run the install line to update.

Bring your own browser stack, the same one your crawler already uses:

```bash
npm i crawlee playwright        # for PlaywrightCrawler
npx playwright install chromium
```

The package has no runtime dependencies. `fetch` is built into Node 18+, and it drives the `page` Crawlee hands your handler, so it stays out of your dependency tree. `crawlee` is an optional peer dependency.

## Quickstart

```ts
import { PlaywrightCrawler } from 'crawlee';
import { solveTurnstileInContext, watchTurnstileHook } from 'crawlee-turnstile';

const crawler = new PlaywrightCrawler({
  // Records turnstile.render() calls, so the site's callback can run later.
  preNavigationHooks: [watchTurnstileHook],

  async requestHandler({ page, request, proxyInfo, log }) {
    await page.waitForTimeout(2500); // give the widget time to pass by itself

    // Reuses an already-earned token, otherwise reads the sitekey,
    // solves via Peak, and injects it. URL + proxy come from the context,
    // so pass proxyInfo along with page and request.
    await solveTurnstileInContext({ page, request, proxyInfo });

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
import { withTurnstile, watchTurnstileHook } from 'crawlee-turnstile';

const crawler = new PlaywrightCrawler({
  preNavigationHooks: [watchTurnstileHook],
  requestHandler: withTurnstile(async ({ page }) => {
    // reaches here already past Turnstile
    await page.click('a.next');
  }),
});
```

By default a failed solve is logged through `ctx.log` and swallowed, so one blocked page does not kill the crawl. Pass `{ throwOnError: true }` to surface it and let Crawlee's retry logic take over.

### PuppeteerCrawler

Same imports, same calls. The hook and the injection use `evaluateOnNewDocument` and `page.evaluate` there:

```ts
import { PuppeteerCrawler } from 'crawlee';
import { solveTurnstileInContext, watchTurnstileHook } from 'crawlee-turnstile';

new PuppeteerCrawler({
  preNavigationHooks: [watchTurnstileHook],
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

## Widgets drawn with `turnstile.render()`

Some sites skip the `<div class="cf-turnstile" data-sitekey="...">` markup and draw the widget from JavaScript: `turnstile.render('#box', { sitekey, callback })`. That page has no `data-sitekey` attribute, Cloudflare puts the iframe inside a closed shadow root, and the success callback is a closure with no global name. Versions up to 1.0.2 threw `no Turnstile widget found on the page` there.

1.1.0 covers both halves:

- **Sitekey.** The solve reads the key from the widget's frame URL in `page.frames()`. Playwright and Puppeteer both list that frame. It keeps looking for 10 seconds (`sitekeyWait`), so a widget that renders late still counts.
- **Callback.** Put `watchTurnstileHook` in `preNavigationHooks`. Before each navigation it registers a small script on the page (`addInitScript` in Playwright, `evaluateOnNewDocument` in Puppeteer). The script wraps `turnstile.render` and keeps the `callback` the site passed. After the solve, the package calls that function with the token, so React state and submit buttons update the way they do after a human pass.

```ts
import { PlaywrightCrawler } from 'crawlee';
import { solveTurnstileInContext, watchTurnstileHook } from 'crawlee-turnstile';

const crawler = new PlaywrightCrawler({
  preNavigationHooks: [watchTurnstileHook],
  async requestHandler(ctx) {
    const token = await solveTurnstileInContext(ctx, {
      onInject: ({ fired }) => ctx.log.info(`callbacks run: ${fired}`),
    });
    ctx.log.info(`token length: ${token.length}`);
  },
});

await crawler.run(['https://peak.fo/demo/cloudflare-turnstile']);
```

That URL is Peak's public test page, and it draws its widget with `turnstile.render()`. The run logs `callbacks run: 1`. Without the hook the solve still returns a token and fills the hidden field, but `fired` is `0`. A page that keeps the token in its own state never sees it: on the test page, Submit then answers "That is not a valid token".

Outside a crawler, call `watchTurnstile` before `goto`:

```ts
import { chromium } from 'playwright';
import { solveTurnstile, watchTurnstile } from 'crawlee-turnstile';

const browser = await chromium.launch();
const page = await browser.newPage();
await watchTurnstile(page); // before goto
await page.goto('https://peak.fo/demo/cloudflare-turnstile');
const token = await solveTurnstile(page);
console.log(token.length);
await browser.close();
```

`watchTurnstile` takes a Playwright page, a Playwright browser context (it then covers every page the context opens), or a Puppeteer page.

## Native pass vs. an API solve

Crawlee and Peak cover different failure modes. Use them together.

- **Let the crawler try first.** A `PlaywrightCrawler` on a residential or ISP proxy, with a real locale and a rendered browser, clears most non-interactive widgets with no solve at all. `solveTurnstileInContext` returns that free token when the response field is already filled.
- **Solve through Peak when it stalls.** Datacenter egress, a high-risk sitekey, or an aggressive site holds the widget open no matter how clean the browser is. That is Peak's job: it returns a token minted against the sitekey, independent of your browser session.
- **Match the egress.** When Crawlee routes through a `ProxyConfiguration`, `solveTurnstileInContext` reads `ctx.proxyInfo` and hands Peak the same proxy (pass the whole context, or include `proxyInfo` when you destructure), so the token is solved from the IP it will be replayed from. A token minted on one network and used from another is more likely to be rejected server-side.

## What it does not do

- **Not the full-page interstitial.** The Cloudflare "Just a moment" page that gates a whole domain and sets `cf_clearance` is a different challenge from an embedded Turnstile widget. This package handles the widget, which renders a `cf-turnstile` element and a `cf-turnstile-response` field. For the interstitial, Peak has a separate `cloudflare5stask`, which needs a proxy; see the [docs](https://peak.fo/docs/turnstile?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile).
- **Not reCAPTCHA or hCaptcha.** Turnstile only.
- **No help on a banned IP.** If the target has already blocked your IP range, get a better egress first. A valid token on a blocked network still gets refused.

## API

### `solveTurnstileInContext(ctx, opts?)`

Solve from inside a Crawlee `requestHandler`. Reads the page URL from `ctx.request.loadedUrl` (falling back to `ctx.request.url`, then `page.url()`) and the proxy from `ctx.proxyInfo`. Returns the token. `opts` accepts everything `solveTurnstile` does, plus a `url` override.

### `withTurnstile(requestHandler, opts?)`

Wrap a `requestHandler` so Turnstile is solved before it runs. Returns a handler with the same signature. `opts.throwOnError` (default `false`) decides whether a solve failure kills the request (letting Crawlee retry) or is logged and skipped.

### `solveTurnstile(page, opts?)`

The core call for a raw Playwright or Puppeteer `page`. Reuses an earned token if present, else reads the sitekey, solves via Peak, and injects the token. Returns the token.

- `apiKey`: Peak key (`pk_...`). Falls back to `PEAK_API_KEY`.
- `url`: page URL the token is minted against. Defaults to `page.url()`.
- `proxy`: proxy handed to Peak, e.g. `http://user:pass@host:port`. Use the browser's egress. With a proxy the Peak task is `turnstiletask`; without one it is `turnstiletaskproxyless`.
- `sitekey`: skip the page read and solve this sitekey.
- `selector`: widget selector. Defaults to `.cf-turnstile`.
- `sitekeyWait`: milliseconds to keep looking for the widget. Defaults to `10000`; `0` checks once.
- `onInject`: function called with `{ inputs, fired, widgets }` after the token is injected. `fired` counts the callbacks that ran.
- `useExisting`: if `true` (default), return a token the browser already earned instead of paying.

### `watchTurnstileHook` · `watchTurnstile(target)`

`watchTurnstileHook` is a Crawlee pre-navigation hook: `preNavigationHooks: [watchTurnstileHook]`. It calls `watchTurnstile(page)` on each page before it navigates. `watchTurnstile(target)` does the same for a Playwright page or browser context, or a Puppeteer page. Both record the `sitekey` and `callback` of every `turnstile.render()` call in the top frame.

### `readSitekey(page, selector?, wait?)` · `existingToken(page)` · `injectToken(page, token)`

The building blocks. `readSitekey` looks in three places, in order: the `data-sitekey` attribute, a `turnstile.render()` call the watch recorded, the widget's frame URL. `wait` is in milliseconds and defaults to `0`. `existingToken` reads a token the browser already earned. `injectToken` writes a token into the response field(s), runs the `data-callback` function and every recorded render callback, and returns `{ inputs, fired, widgets }`.

### `sitekeyFromSrc(url)`

Returns the sitekey inside a `challenges.cloudflare.com` frame URL, or `null`. It reads the path form Cloudflare uses today and the older `?sitekey=` form.

### `solveWithPeak(opts)`

The raw Peak call with no page involved. Returns the token string or throws `PeakError`.

## How it works

1. If `useExisting`, read `cf-turnstile-response`; a filled field means the browser already passed, so return that token and skip the solve.
2. Read the sitekey: the `data-sitekey` attribute first, then a recorded `turnstile.render()` call, then the widget's frame URL. Keep looking for `sitekeyWait` milliseconds.
3. Call Peak `POST https://api.peak.fo/solve` with the `sitekey`, `url`, and your optional `proxy`, over the `X-API-Key` header. The `task_type` is `turnstiletask` with a proxy and `turnstiletaskproxyless` without one. Both bill the same rate. Peak returns `{"success": true, "data": {"token": "..."}}`.
4. Inject the token into every `cf-turnstile-response` field (creating a hidden input if the widget has not rendered one) and call the widget's `data-callback` function plus every callback the watch recorded from `turnstile.render()`, so the host page's success handler runs and the crawl continues.

## Troubleshooting

`solveTurnstile` and `solveTurnstileInContext` throw `PeakError`. `withTurnstile` catches it by default and writes `[turnstile] solve skipped: <message>` to the Crawlee log at warning level, so read the log before you assume the solve ran.

- **`PeakError: no Turnstile widget found on the page`, and the page shows a widget.** Versions up to 1.0.2 looked for a `data-sitekey` attribute or an iframe a selector can reach. A site that calls `turnstile.render()` has neither, so the solve stopped before any Peak call. Under `withTurnstile` the only trace was a `[turnstile] solve skipped` warning. 1.1.0 reads the key from the frame list. We ran it in a `PlaywrightCrawler` (Playwright 1.66.1) and a `PuppeteerCrawler` (Puppeteer 26.3.0) on Crawlee 4.0.1 against `https://peak.fo/demo/cloudflare-turnstile`, with a real Peak solve each time: 773-character token, one callback fired, and the page's own Submit answered "Verified valid". Re-run `npm i github:CircuitSavage/crawlee-turnstile`.
- **`npm i crawlee-turnstile` returns `E404`.** The package is not on the npm registry yet. Install it with `npm i github:CircuitSavage/crawlee-turnstile`.
- **`PeakError: Peak solve failed: Missing required fields: sitekey, url, proxy`.** Versions before 1.0.2 sent `turnstiletask` on every call. Peak requires a proxy for that task, so each solve without one failed: any crawler with no `ProxyConfiguration`, and the old quickstart, which left `proxyInfo` out of the context. Under `withTurnstile` the failure only shows as a `[turnstile] solve skipped` warning. 1.0.2 sends `turnstiletaskproxyless` when there is no proxy. We checked it in a `PlaywrightCrawler` on Crawlee 4.0.0 and Playwright 1.65.2 with a real Peak solve: 773-character token, field filled, callback fired, 1.2 seconds. Re-run `npm i github:CircuitSavage/crawlee-turnstile`.
- **`PeakError: missing Peak API key (set PEAK_API_KEY or pass apiKey)`.** Neither `apiKey` nor `PEAK_API_KEY` held a key. Keys start with `pk_`; the free one comes from the [dashboard](https://peak.fo/?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile).
- **`PeakError: no Turnstile widget found on the page after 10000 ms (pass sitekey, or raise sitekeyWait)`.** In those 10 seconds the page showed no `data-sitekey` element, no recorded `turnstile.render()` call and no `challenges.cloudflare.com` frame. Some pages draw the widget after a click or a scroll: do that in your handler first, raise `sitekeyWait`, or pass `sitekey`. [How to find a Cloudflare Turnstile sitekey](https://blog.peak.fo/how-to-find-a-cloudflare-turnstile-sitekey/) shows where sites hide it.
- **`PeakError: Peak solve failed: ...`** Peak answered without `success: true`. The text after the colon is Peak's own reason, or the HTTP status when there was none: an unknown key, an empty balance, a sitekey that does not belong to the URL, or a proxy Peak could not connect through. The [Cloudflare Turnstile error codes](https://blog.peak.fo/cloudflare-turnstile-error-codes/) post covers the widget-side codes (110200, 300030, 600010 and the rest).
- **`TypeError: fetch failed`.** The HTTPS call to `api.peak.fo` never completed: DNS, TLS, or a firewall on your side. Node's built-in `fetch` ignores `HTTPS_PROXY` by default, and the `proxy` option is forwarded to Peak for the solve, so neither one routes this call.
- **`PeakError: global fetch is not available; use Node 18+ or pass fetchImpl`.** The runtime is older than Node 18.
- **The token came back and the form still does nothing.** Pass `onInject` and read `fired`. With `fired: 0` the field is filled but no callback ran: the site passed a closure to `turnstile.render({ callback })` and nothing recorded it. Add `watchTurnstileHook` to `preNavigationHooks`, or call `watchTurnstile(page)` before `goto`. The watch has to be in place before the page loads, so adding it inside `requestHandler` is too late for that page. [cf-turnstile-response is empty](https://blog.peak.fo/cf-turnstile-response-empty/) and [the cf-turnstile-response token explained](https://blog.peak.fo/the-cf-turnstile-response-token-explained/) cover the field.
- **The submit returns 403, or Crawlee retries the request and it fails again.** The site refused the token. A token works once and expires 300 seconds after Cloudflare issues it. Check that `ctx.proxyInfo` is set, so Peak solves from the IP that submits. [Cloudflare Turnstile 403](https://blog.peak.fo/cloudflare-turnstile-403-scraper-fix/) walks through the refusal.
- **The page shows "Just a moment..." and has no widget.** That page is the managed 5-second challenge. It wants a `cf_clearance` cookie, and this package injects widget tokens. [Turnstile token vs cookie](https://blog.peak.fo/cloudflare-turnstile-token-vs-cookie/) explains the difference, and [the Cloudflare 5-second challenge explained](https://blog.peak.fo/the-cloudflare-5-second-challenge-explained/) covers the interstitial.

Two longer reads: [How to scrape Cloudflare-protected sites without getting blocked](https://blog.peak.fo/how-to-scrape-cloudflare-protected-sites-without-getting-blocked/) and the [2026 Turnstile developer guide](https://blog.peak.fo/how-to-solve-cloudflare-turnstile-in-2026-dev-guide/).

## Powered by Peak

This uses [Peak](https://peak.fo/?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile), a solver API for Cloudflare Turnstile and the 5-second challenge.

- **$0.90 per 1,000** successful Turnstile solves, down to **$0.35 at volume**.
- **Pay only for successes.** A failed solve is not billed.
- **1,000 free solves** to start, no card.

→ [Get a free API key](https://peak.fo/?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile) · [Turnstile docs](https://peak.fo/docs/turnstile?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile) · [Pricing](https://peak.fo/?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile#pricing)

## Related

Other JavaScript wrappers for the same API: [puppeteer-extra-plugin-turnstile](https://github.com/CircuitSavage/puppeteer-extra-plugin-turnstile). Python browser wrappers: [playwright-turnstile](https://github.com/CircuitSavage/playwright-turnstile) · [patchright-turnstile](https://github.com/CircuitSavage/patchright-turnstile) · [camoufox-turnstile](https://github.com/CircuitSavage/camoufox-turnstile) · [nodriver-turnstile](https://github.com/CircuitSavage/nodriver-turnstile) · [pydoll-turnstile](https://github.com/CircuitSavage/pydoll-turnstile) · [drissionpage-turnstile](https://github.com/CircuitSavage/drissionpage-turnstile) · [selenium-turnstile](https://github.com/CircuitSavage/selenium-turnstile) · [botasaurus-turnstile](https://github.com/CircuitSavage/botasaurus-turnstile). No browser: [cloudscraper-turnstile](https://github.com/CircuitSavage/cloudscraper-turnstile) · [turnstile-curl](https://github.com/CircuitSavage/turnstile-curl) · [scrapy-turnstile](https://github.com/CircuitSavage/scrapy-turnstile) · [scrapling-turnstile](https://github.com/CircuitSavage/scrapling-turnstile). Agents: [browser-use-turnstile](https://github.com/CircuitSavage/browser-use-turnstile) · [crewai-turnstile](https://github.com/CircuitSavage/crewai-turnstile) · [langchain-turnstile](https://github.com/CircuitSavage/langchain-turnstile). Full list in [awesome-turnstile-solvers](https://github.com/CircuitSavage/awesome-turnstile-solvers).

[cloudflare-turnstile-reversed](https://github.com/CircuitSavage/cloudflare-turnstile-reversed) documents the challenge flow, the widget parameters and the fingerprinting the widget runs before it hands out a token.

## Legitimate use

Built for automation, QA, and scraping public data. Respect each site's Terms of Service and `robots.txt`, and don't point it at credential stuffing or other abuse. How you use it is on you.

## License

MIT. See [LICENSE](./LICENSE).
