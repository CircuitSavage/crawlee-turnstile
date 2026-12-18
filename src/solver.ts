import { solveWithPeak, PeakError } from './peak.js';

export const DEFAULT_SELECTOR = '.cf-turnstile';
export const DEFAULT_SITEKEY_WAIT = 10000;
const POLL_MS = 250;

/**
 * Script for watchTurnstile(). It wraps turnstile.render so the sitekey and
 * the success callback of a widget drawn from JavaScript stay on the page in
 * window.__ptWidgets. Those widgets carry no data-sitekey and no
 * data-callback attribute.
 *
 * api.js refuses to start when "turnstile" is already a property of window,
 * so there is no setter trap. A script's load event fires before api.js runs
 * the site's onload callback, and that is early enough to wrap render.
 */
export const WATCH_RENDER_JS = `(() => {
  if (window.top !== window || window.__ptWatching) return;
  window.__ptWatching = true;
  window.__ptWidgets = [];
  const wrap = (ts) => {
    try {
      if (!ts || ts.__ptWrapped || typeof ts.render !== 'function') return ts;
      const render = ts.render;
      ts.render = function (container, params) {
        try {
          const p = params || {};
          window.__ptWidgets.push({ sitekey: p.sitekey, callback: p.callback });
        } catch (e) {}
        return render.apply(this, arguments);
      };
      ts.__ptWrapped = true;
    } catch (e) {}
    return ts;
  };
  const check = () => { try { wrap(window.turnstile); } catch (e) {} };
  document.addEventListener('load', check, true);
  document.addEventListener('readystatechange', check, true);
})()`;

/** What injectToken() reports back from the page. */
export interface InjectResult {
  /** Response fields written. */
  inputs: number;
  /** Success callbacks that ran. */
  fired: number;
  /** Widget elements found in the DOM. */
  widgets: number;
}

/**
 * A Playwright or Puppeteer Page. Typed loosely so this package pulls in
 * neither library at runtime.
 */
export interface PageLike {
  url(): string;
  evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
  /** Both libraries list the widget frame here, closed shadow root or not. */
  frames?(): Array<{ url(): string }>;
  /** Playwright (page or browser context). */
  addInitScript?(script: string): Promise<unknown>;
  /** Puppeteer. */
  evaluateOnNewDocument?(script: string): Promise<unknown>;
}

/** Anything watchTurnstile() can register the render watch on. */
export type WatchTarget = Pick<PageLike, 'addInitScript' | 'evaluateOnNewDocument'>;

export interface SolveTurnstileOptions {
  /** Peak API key (pk_...). Falls back to process.env.PEAK_API_KEY. */
  apiKey?: string;
  /** Page URL the token is minted against. Defaults to page.url(). */
  url?: string;
  /** Proxy handed to Peak. Use the same egress the browser goes out on. */
  proxy?: string;
  /** Skip the page read and solve this sitekey directly. */
  sitekey?: string;
  /** CSS selector for the widget. Defaults to `.cf-turnstile`. */
  selector?: string;
  /**
   * Milliseconds to keep looking for the widget before giving up.
   * Defaults to 10000. 0 checks once.
   */
  sitekeyWait?: number;
  /** Turnstile action / cData / pagedata, when the widget sets them. */
  action?: string;
  cData?: string;
  pageData?: string;
  /**
   * If true (default), reuse a token the browser already earned instead of
   * paying Peak for a solve.
   */
  useExisting?: boolean;
  /** Called with { inputs, fired, widgets } after the token is injected. */
  onInject?: (result: InjectResult) => void;
  /** Endpoint / fetch overrides (tests, self-hosted). */
  endpoint?: string;
  fetchImpl?: import('./peak.js').FetchLike;
}

const SRC_QUERY_RE = /[?&]sitekey=([^&#]+)/;
const SRC_PATH_RE = /\/([0-9]x[0-9A-Za-z_-]{16,})(?=[/?#]|$)/;

/**
 * Pull the sitekey out of a Turnstile iframe URL.
 *
 * Cloudflare puts it in the path today
 * (.../turnstile/f/av0/rch/abcde/0x4AAAAAAA.../auto/...). Older widgets used
 * a ?sitekey= parameter. Both forms are read.
 */
export function sitekeyFromSrc(src: unknown): string | null {
  if (typeof src !== 'string' || !src.includes('challenges.cloudflare.com')) return null;
  const query = SRC_QUERY_RE.exec(src);
  if (query) {
    try {
      return decodeURIComponent(query[1]);
    } catch {
      return query[1];
    }
  }
  const path = SRC_PATH_RE.exec(src);
  return path ? path[1] : null;
}

/* c8 ignore start -- these run in the browser, not under the node test runner */

/** Read data-sitekey from the widget element, or from any element that has one. */
function readAttributeInPage(selector: string): string | null {
  const pick = (sel: string): string | null => {
    try {
      const el = document.querySelector(sel);
      return (el && el.getAttribute('data-sitekey')) || null;
    } catch (e) {
      return null; // a selector the page can't parse
    }
  };
  return pick(selector) || pick('[data-sitekey]');
}

/** The sitekey of the last turnstile.render() call the watch recorded. */
function recordedSitekeyInPage(): string | null {
  const seen = (window as unknown as { __ptWidgets?: Array<{ sitekey?: unknown }> }).__ptWidgets || [];
  for (let i = seen.length - 1; i >= 0; i--) {
    if (seen[i] && seen[i].sitekey) return String(seen[i].sitekey);
  }
  return null;
}

/** Return the token already in `cf-turnstile-response`, if the widget self-passed. */
function existingTokenInPage(): string | null {
  const input = document.querySelector<HTMLInputElement>(
    'input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"]',
  );
  const val = input?.value;
  return val && val.length > 20 ? val : null;
}

/**
 * Write the token into the response field(s) and run the success callbacks:
 * the data-callback function, and every callback the watch recorded from
 * turnstile.render(). Each distinct function runs once.
 */
export function injectTokenInPage(token: string): { inputs: number; fired: number; widgets: number } {
  const widgets = Array.from(document.querySelectorAll('.cf-turnstile, [data-sitekey]'));
  let inputs = 0;
  let fired = 0;
  const ran: unknown[] = [];

  const notify = (input: Element): void => {
    if (typeof input.dispatchEvent !== 'function' || typeof Event !== 'function') return;
    try {
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (e) {
      /* ignore */
    }
  };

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

  const fire = (cb: unknown): void => {
    const fn = typeof cb === 'string' ? (window as unknown as Record<string, unknown>)[cb] : cb;
    if (typeof fn !== 'function' || ran.indexOf(fn) !== -1) return;
    ran.push(fn);
    try {
      (fn as (t: string) => void)(token);
      fired++;
    } catch (e) {
      /* callback threw; keep going */
    }
  };

  if (widgets.length) {
    for (const w of widgets) setInput(w.closest('form') || w);
  } else {
    setInput(document.querySelector('form') || document.body || document.documentElement);
  }

  // Update any pre-existing response fields anywhere on the page.
  for (const i of Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="cf-turnstile-response"]'),
  )) {
    i.value = token;
    notify(i);
  }

  for (const w of widgets) fire(w.getAttribute('data-callback'));

  // Callbacks passed to turnstile.render(), recorded by watchTurnstile().
  const seen = (window as unknown as { __ptWidgets?: Array<{ callback?: unknown }> }).__ptWidgets || [];
  for (let i = 0; i < seen.length; i++) fire(seen[i] && seen[i].callback);

  return { inputs, fired, widgets: widgets.length };
}

/* c8 ignore stop */

/**
 * The sitekey from the widget's frame URL. turnstile.render() puts the iframe
 * in a closed shadow root, so selectors can't reach it. Playwright and
 * Puppeteer still list the frame.
 */
function sitekeyFromFrames(page: PageLike): string | null {
  if (typeof page.frames !== 'function') return null;
  let frames: Array<{ url(): string }>;
  try {
    frames = page.frames() || [];
  } catch {
    return null;
  }
  for (const frame of frames) {
    let sitekey: string | null = null;
    try {
      sitekey = sitekeyFromSrc(frame.url());
    } catch {
      /* detached frame */
    }
    if (sitekey) return sitekey;
  }
  return null;
}

async function readSitekeyOnce(page: PageLike, selector: string): Promise<string | null> {
  try {
    const attr = await page.evaluate(readAttributeInPage, selector);
    if (attr && typeof attr === 'string') return attr;
  } catch {
    /* page navigating */
  }
  try {
    const recorded = await page.evaluate(
      recordedSitekeyInPage as unknown as (a: undefined) => string | null,
      undefined,
    );
    if (recorded && typeof recorded === 'string') return recorded;
  } catch {
    /* page navigating */
  }
  return sitekeyFromFrames(page);
}

/**
 * Read the Turnstile sitekey from the page, or null. Order: a data-sitekey
 * attribute, a turnstile.render() call recorded by watchTurnstile(), the
 * widget's frame URL.
 *
 * @param wait Milliseconds to keep looking. 0 (default) checks once.
 */
export async function readSitekey(
  page: PageLike,
  selector: string = DEFAULT_SELECTOR,
  wait = 0,
): Promise<string | null> {
  const deadline = Date.now() + Math.max(Number(wait) || 0, 0);
  for (;;) {
    const sitekey = await readSitekeyOnce(page, selector || DEFAULT_SELECTOR);
    if (sitekey || Date.now() >= deadline) return sitekey || null;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/**
 * Record turnstile.render() calls. Call it before the page navigates: on a
 * Playwright page or browser context, or on a Puppeteer page. In a crawler,
 * put `watchTurnstileHook` in `preNavigationHooks` instead.
 */
export async function watchTurnstile(target: WatchTarget): Promise<void> {
  if (typeof target.addInitScript === 'function') {
    await target.addInitScript(WATCH_RENDER_JS);
  } else if (typeof target.evaluateOnNewDocument === 'function') {
    await target.evaluateOnNewDocument(WATCH_RENDER_JS);
  } else {
    throw new PeakError('watchTurnstile needs a Playwright page or context, or a Puppeteer page');
  }
}

/**
 * A Crawlee pre-navigation hook that calls watchTurnstile() on each page:
 * `preNavigationHooks: [watchTurnstileHook]`. Works in PlaywrightCrawler and
 * PuppeteerCrawler.
 */
export async function watchTurnstileHook(ctx: { page: WatchTarget }): Promise<void> {
  await watchTurnstile(ctx.page);
}

/** Return a token the browser already earned (filled response field), or null. */
export async function existingToken(page: PageLike): Promise<string | null> {
  return page.evaluate(
    existingTokenInPage as unknown as (a: undefined) => string | null,
    undefined,
  );
}

/** Inject a solved token into the page and run the widget callbacks. */
export async function injectToken(page: PageLike, token: string): Promise<InjectResult> {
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

  const wait = opts.sitekeyWait ?? DEFAULT_SITEKEY_WAIT;
  const sitekey = opts.sitekey ?? (await readSitekey(page, opts.selector, wait));
  if (!sitekey) {
    throw new PeakError(
      `no Turnstile widget found on the page after ${Number(wait) || 0} ms (pass sitekey, or raise sitekeyWait)`,
    );
  }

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

  const result = await injectToken(page, token);
  if (typeof opts.onInject === 'function') opts.onInject(result);
  return token;
}
