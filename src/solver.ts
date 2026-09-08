import { solveWithPeak, PeakError } from './peak.js';

export const DEFAULT_SELECTOR = '.cf-turnstile';

/**
 * A Playwright or Puppeteer Page — both expose url(), $eval, and evaluate.
 * Typed loosely so this package pulls in neither library at runtime.
 */
export interface PageLike {
  url(): string;
  $eval<R>(selector: string, fn: (el: Element) => R): Promise<R>;
  evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
}

export interface SolveTurnstileOptions {
  /** Peak API key (pk_...). Falls back to process.env.PEAK_API_KEY. */
  apiKey?: string;
  /** Page URL the token is minted against. Defaults to page.url(). */
  url?: string;
  /** Proxy handed to Peak. Use the same egress the browser goes out on. */
  proxy?: string;
  /** Skip the DOM read and solve this sitekey directly. */
  sitekey?: string;
  /** CSS selector for the widget. Defaults to `.cf-turnstile`. */
  selector?: string;
  /** Turnstile action / cData / pagedata, when the widget sets them. */
  action?: string;
  cData?: string;
  pageData?: string;
  /**
   * If true (default), reuse a token the browser already earned instead of
   * paying Peak for a solve.
   */
  useExisting?: boolean;
  /** Endpoint / fetch overrides (tests, self-hosted). */
  endpoint?: string;
  fetchImpl?: import('./peak.js').FetchLike;
}

/* c8 ignore start -- these run in the browser, not under the node test runner */

/** Read the sitekey from the widget, or scrape it from the Cloudflare iframe src. */
function readSitekeyInPage(): string | null {
  const el = document.querySelector('.cf-turnstile[data-sitekey], [data-sitekey]');
  const key = el?.getAttribute('data-sitekey');
  if (key) return key;
  const iframe = document.querySelector<HTMLIFrameElement>(
    'iframe[src*="challenges.cloudflare.com"]',
  );
  const match = iframe?.src.match(/[?&/](?:sitekey|k)=([^&/]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

/** Return the token already in `cf-turnstile-response`, if the widget self-passed. */
function existingTokenInPage(): string | null {
  const input = document.querySelector<HTMLInputElement>(
    'input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"]',
  );
  const val = input?.value;
  return val && val.length > 20 ? val : null;
}

/** Write the token into the response field(s) and fire the widget callback. */
function injectTokenInPage(token: string): { inputs: number; fired: number; widgets: number } {
  const widgets = Array.from(document.querySelectorAll('.cf-turnstile, [data-sitekey]'));
  let inputs = 0;
  let fired = 0;

  const setInput = (scope: Element): void => {
    let input = scope.querySelector<HTMLInputElement>('input[name="cf-turnstile-response"]');
    if (!input) {
      input = document.createElement('input');
      input.type = 'hidden';
      input.name = 'cf-turnstile-response';
      scope.appendChild(input);
    }
    input.value = token;
    inputs++;
  };

  if (widgets.length) {
    for (const w of widgets) {
      setInput(w.closest('form') ?? w);
      const cbName = w.getAttribute('data-callback');
      if (cbName && typeof (window as unknown as Record<string, unknown>)[cbName] === 'function') {
        try {
          (window as unknown as Record<string, (t: string) => void>)[cbName](token);
          fired++;
        } catch {
          /* callback threw; ignore and keep going */
        }
      }
    }
  } else {
    setInput(document.body ?? document.documentElement);
  }

  // Update any pre-existing response inputs anywhere on the page.
  for (const i of Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="cf-turnstile-response"]'),
  )) {
    i.value = token;
  }

  return { inputs, fired, widgets: widgets.length };
}

/* c8 ignore stop */

/** Read the Turnstile sitekey rendered on the page, or null. */
export async function readSitekey(page: PageLike): Promise<string | null> {
  return page.evaluate(readSitekeyInPage as unknown as (a: undefined) => string | null, undefined);
}

/** Return a token the browser already earned (filled response field), or null. */
export async function existingToken(page: PageLike): Promise<string | null> {
  return page.evaluate(
    existingTokenInPage as unknown as (a: undefined) => string | null,
    undefined,
  );
}

/** Inject a solved token into the page and fire the widget callback. */
export async function injectToken(
  page: PageLike,
  token: string,
): Promise<{ inputs: number; fired: number; widgets: number }> {
  return page.evaluate(injectTokenInPage, token);
}

/**
 * End-to-end: reuse an already-earned token if present, otherwise read the
 * sitekey, solve it via Peak, and inject the token into the page. Returns the
 * token string.
 *
 * Works with a Playwright or a Puppeteer page, so it drops straight into a
 * Crawlee `PlaywrightCrawler` or `PuppeteerCrawler` `requestHandler`.
 */
export async function solveTurnstile(page: PageLike, opts: SolveTurnstileOptions = {}): Promise<string> {
  const apiKey = opts.apiKey ?? process.env.PEAK_API_KEY;
  const useExisting = opts.useExisting ?? true;

  if (useExisting) {
    const already = await existingToken(page);
    if (already) return already;
  }

  if (!apiKey) {
    throw new PeakError('missing Peak API key (set PEAK_API_KEY or pass apiKey)');
  }

  const sitekey = opts.sitekey ?? (await readSitekey(page));
  if (!sitekey) throw new PeakError('no Turnstile widget found on the page');

  const url = opts.url ?? page.url();

  const token = await solveWithPeak({
    apiKey,
    sitekey,
    url,
    proxy: opts.proxy,
    action: opts.action,
    cData: opts.cData,
    pageData: opts.pageData,
    endpoint: opts.endpoint,
    fetchImpl: opts.fetchImpl,
  });

  await injectToken(page, token);
  return token;
}
