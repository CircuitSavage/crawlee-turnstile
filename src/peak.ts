/**
 * Peak API client for Cloudflare Turnstile.
 *
 * Contract (https://peak.fo/docs/turnstile):
 *   POST https://api.peak.fo/solve
 *   Headers: X-API-Key: pk_..., Content-Type: application/json
 *   Body:    { task_type, sitekey, url, proxy? }
 *            task_type is "turnstiletask" with a proxy and
 *            "turnstiletaskproxyless" without one. Peak rejects
 *            "turnstiletask" when the body carries no proxy.
 *   OK:      { success: true, data: { token }, cost? }
 *   Fail:    { success: false, error }
 */

export const DEFAULT_ENDPOINT = 'https://api.peak.fo/solve';

/** Minimal fetch signature so tests can pass a stub without pulling in DOM libs. */
export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
  },
) => Promise<{ status: number; json(): Promise<unknown> }>;

export interface PeakSolveOptions {
  /** Peak API key (pk_...). Falls back to process.env.PEAK_API_KEY at the call site. */
  apiKey: string;
  /** Turnstile sitekey read from the page. */
  sitekey: string;
  /** URL of the page hosting the widget. */
  url: string;
  /** Optional proxy, e.g. http://user:pass@host:port. Match the browser's egress. */
  proxy?: string;
  /** Optional Turnstile action. */
  action?: string;
  /** Optional Turnstile cData. */
  cData?: string;
  /** Optional Turnstile pagedata (chlPageData). */
  pageData?: string;
  /** Override the Peak endpoint (tests / self-hosted). */
  endpoint?: string;
  /** Override fetch (tests). Defaults to the global fetch (Node 18+). */
  fetchImpl?: FetchLike;
}

/** Thrown when Peak refuses or fails a solve. */
export class PeakError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PeakError';
  }
}

interface PeakResponse {
  success?: boolean;
  error?: string;
  data?: { token?: string };
}

/** The task Peak accepts for this call: proxied with a proxy, proxyless without. */
export function taskTypeFor(proxy?: string): 'turnstiletask' | 'turnstiletaskproxyless' {
  return proxy ? 'turnstiletask' : 'turnstiletaskproxyless';
}

/**
 * Solve a Turnstile challenge through Peak and return the token string.
 * Throws PeakError on any non-success response.
 */
export async function solveWithPeak(opts: PeakSolveOptions): Promise<string> {
  const {
    apiKey,
    sitekey,
    url,
    proxy,
    action,
    cData,
    pageData,
    endpoint = DEFAULT_ENDPOINT,
    fetchImpl,
  } = opts;

  if (!apiKey) throw new PeakError('missing Peak API key (set PEAK_API_KEY or pass apiKey)');
  if (!sitekey) throw new PeakError('missing sitekey');
  if (!url) throw new PeakError('missing url');

  const doFetch = (fetchImpl ?? (globalThis.fetch as unknown as FetchLike)) as FetchLike | undefined;
  if (typeof doFetch !== 'function') {
    throw new PeakError('global fetch is not available; use Node 18+ or pass fetchImpl');
  }

  const body: Record<string, string> = { task_type: taskTypeFor(proxy), sitekey, url };
  if (proxy) body.proxy = proxy;
  if (action) body.action = action;
  if (cData) body.cdata = cData;
  if (pageData) body.pagedata = pageData;

  const res = await doFetch(endpoint, {
    method: 'POST',
    headers: {
      'X-API-Key': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  let json: PeakResponse;
  try {
    json = (await res.json()) as PeakResponse;
  } catch {
    throw new PeakError(`Peak returned a non-JSON response (HTTP ${res.status})`);
  }

  if (!json || json.success !== true) {
    throw new PeakError(`Peak solve failed: ${json?.error ?? `HTTP ${res.status}`}`);
  }

  const token = json.data?.token;
  if (!token) throw new PeakError('Peak response missing data.token');

  return token;
}
