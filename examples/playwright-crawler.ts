/**
 * Runnable Crawlee PlaywrightCrawler example.
 *
 *   npm i crawlee crawlee-turnstile playwright
 *   npx playwright install chromium
 *   PEAK_API_KEY=pk_your_api_key npx tsx examples/playwright-crawler.ts
 *
 * Grab a free key at
 * https://peak.fo/?utm_source=github&utm_medium=readme&utm_campaign=packages&utm_content=crawlee-turnstile
 */
import { PlaywrightCrawler } from 'crawlee';
import { solveTurnstileInContext, watchTurnstileHook } from 'crawlee-turnstile';

const crawler = new PlaywrightCrawler({
  // Turnstile scores the IP. On datacenter egress a residential/ISP proxy
  // is what lets the solved token pass server-side.
  // proxyConfiguration: new ProxyConfiguration({ proxyUrls: ['http://user:pass@host:port'] }),

  // Records turnstile.render() calls before each page loads, so the solve
  // can run the callback the site passed to it.
  preNavigationHooks: [watchTurnstileHook],

  async requestHandler({ page, request, proxyInfo, log }) {
    log.info(`Opening ${request.url}`);

    // Give the widget time to pass by itself.
    await page.waitForTimeout(2500);

    // Clears the Turnstile wall: reuses a token the browser already earned,
    // otherwise reads the sitekey, solves through Peak, injects the token,
    // and fires the widget callback. URL + proxy come from the Crawlee context.
    const token = await solveTurnstileInContext({ page, request, proxyInfo });
    log.info(`Turnstile cleared (token ${token.slice(0, 12)}…)`);

    // From here the page is past the wall. Scrape as usual.
    await page.click('button[type=submit]').catch(() => {});
    await page.waitForLoadState('networkidle');

    log.info(`Title: ${await page.title()}`);
  },

  maxRequestsPerCrawl: 5,
});

await crawler.run(['https://protected.example/login']);
