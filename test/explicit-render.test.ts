import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import {
  solveTurnstile,
  readSitekey,
  watchTurnstile,
  watchTurnstileHook,
  sitekeyFromSrc,
  injectTokenInPage,
  WATCH_RENDER_JS,
  type InjectResult,
  type PageLike,
} from '../src/solver.js';
import { solveTurnstileInContext } from '../src/handler.js';
import { type FetchLike } from '../src/peak.js';

const KEY = '0x4AAAAAAGSWI6OU6d73zgSI';
const FRAME_URL =
  'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/turnstile/f/av0/rch/maizx/' +
  KEY +
  '/auto/fbE/new/normal?lang=auto';
const TOKEN = 'XXXX.TEST';

function okFetch(): { fetch: FetchLike; calls: Array<Record<string, unknown>> } {
  const calls: Array<Record<string, unknown>> = [];
  const fetch: FetchLike = async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return { status: 200, json: async () => ({ success: true, data: { token: TOKEN } }) };
  };
  return { fetch, calls };
}

interface BareOpts {
  recorded?: string | null | (() => string | null);
  frames?: string[] | (() => string[]);
  fired?: number;
  noFrames?: boolean;
  throwing?: boolean;
}

/** A page with no data-sitekey element. Options add a recorded render or a frame. */
function barePage(o: BareOpts = {}) {
  const state = { evals: 0, injected: null as string | null };
  const page: PageLike & { state: typeof state } = {
    state,
    url: () => 'https://target.example/login',
    async evaluate<R, A>(fn: (a: A) => R, arg: A): Promise<R> {
      state.evals++;
      if (o.throwing) throw new Error('Execution context was destroyed');
      if ((fn as unknown) === injectTokenInPage) {
        state.injected = arg as unknown as string;
        return { inputs: 1, fired: o.fired ?? 0, widgets: 0 } as unknown as R;
      }
      if (fn.name !== 'recordedSitekeyInPage') return null as unknown as R;
      return (typeof o.recorded === 'function' ? o.recorded() : (o.recorded ?? null)) as unknown as R;
    },
  };
  if (!o.noFrames) {
    page.frames = () => {
      const urls = typeof o.frames === 'function' ? o.frames() : (o.frames ?? []);
      return urls.map((u) => ({ url: () => u }));
    };
  }
  return page;
}

describe('sitekeyFromSrc', () => {
  it('reads the path form', () => {
    expect(sitekeyFromSrc(FRAME_URL)).toBe(KEY);
  });
  it('reads the old query form', () => {
    expect(sitekeyFromSrc('https://challenges.cloudflare.com/turnstile/v0/x?sitekey=1x00000000000000000000AA&theme=light')).toBe(
      '1x00000000000000000000AA',
    );
  });
  it('ignores other hosts and junk', () => {
    expect(sitekeyFromSrc('https://example.com/' + KEY + '/')).toBeNull();
    expect(sitekeyFromSrc('https://challenges.cloudflare.com/turnstile/v0/api.js')).toBeNull();
    expect(sitekeyFromSrc(undefined)).toBeNull();
  });
});

describe('readSitekey', () => {
  it('falls back to the widget frame URL', async () => {
    expect(await readSitekey(barePage({ frames: ['about:blank', FRAME_URL] }))).toBe(KEY);
  });
  it('prefers a recorded render call over the frame list', async () => {
    expect(await readSitekey(barePage({ recorded: '0xRECORDED_KEY_AAAAAAA', frames: [FRAME_URL] }))).toBe(
      '0xRECORDED_KEY_AAAAAAA',
    );
  });
  it('returns null at once when wait is 0', async () => {
    const page = barePage();
    const t = Date.now();
    expect(await readSitekey(page, undefined, 0)).toBeNull();
    expect(Date.now() - t).toBeLessThan(200);
  });
  it('polls until a late widget shows up', async () => {
    let n = 0;
    const page = barePage({ frames: () => (++n >= 3 ? [FRAME_URL] : []) });
    expect(await readSitekey(page, undefined, 5000)).toBe(KEY);
    expect(n).toBe(3);
  });
  it('survives a page with no frames() and a throwing evaluate', async () => {
    expect(await readSitekey(barePage({ noFrames: true, throwing: true }))).toBeNull();
  });
});

describe('solveTurnstile on a turnstile.render() page', () => {
  it('uses the frame sitekey and reports the inject result', async () => {
    const page = barePage({ frames: [FRAME_URL], fired: 1 });
    const net = okFetch();
    let seen: InjectResult | null = null;
    const token = await solveTurnstile(page, {
      apiKey: 'pk_test',
      fetchImpl: net.fetch,
      onInject: (r) => {
        seen = r;
      },
    });
    expect(token).toBe(TOKEN);
    expect(net.calls[0].sitekey).toBe(KEY);
    expect(net.calls[0].task_type).toBe('turnstiletaskproxyless');
    expect(page.state.injected).toBe(TOKEN);
    expect(seen).toEqual({ inputs: 1, fired: 1, widgets: 0 });
  });

  it('names the wait in the no-widget error and makes no Peak call', async () => {
    const net = okFetch();
    await expect(
      solveTurnstile(barePage(), { apiKey: 'pk_test', fetchImpl: net.fetch, sitekeyWait: 300 }),
    ).rejects.toThrow('no Turnstile widget found on the page after 300 ms');
    expect(net.calls.length).toBe(0);
  });

  it('solveTurnstileInContext passes sitekeyWait and onInject through', async () => {
    const page = barePage({ frames: [FRAME_URL] });
    const net = okFetch();
    let called = false;
    await solveTurnstileInContext(
      { page, request: { loadedUrl: 'https://target.example/after-redirect' }, proxyInfo: { url: 'http://u:p@h:1' } },
      { apiKey: 'pk_test', fetchImpl: net.fetch, sitekeyWait: 0, onInject: () => { called = true; } },
    );
    expect(net.calls[0]).toMatchObject({
      sitekey: KEY,
      url: 'https://target.example/after-redirect',
      proxy: 'http://u:p@h:1',
      task_type: 'turnstiletask',
    });
    expect(called).toBe(true);
  });
});

describe('watchTurnstile', () => {
  it('uses addInitScript on a Playwright page or context', async () => {
    const scripts: string[] = [];
    await watchTurnstile({ addInitScript: async (s) => { scripts.push(s); } });
    expect(scripts).toEqual([WATCH_RENDER_JS]);
  });
  it('uses evaluateOnNewDocument on a Puppeteer page', async () => {
    const scripts: string[] = [];
    await watchTurnstile({ evaluateOnNewDocument: async (s) => { scripts.push(s); } });
    expect(scripts).toEqual([WATCH_RENDER_JS]);
  });
  it('throws on something that is neither', async () => {
    await expect(watchTurnstile({})).rejects.toThrow(/watchTurnstile needs/);
  });
  it('watchTurnstileHook registers the watch on ctx.page', async () => {
    const scripts: string[] = [];
    await watchTurnstileHook({ page: { addInitScript: async (s) => { scripts.push(s); } } });
    expect(scripts).toEqual([WATCH_RENDER_JS]);
  });
});

type Listener = () => void;

/** Run the watch script in a sandbox that mimics a top-level window. */
function sandbox() {
  const listeners: Record<string, Listener[]> = {};
  const win: Record<string, any> = {};
  win.window = win;
  win.top = win;
  win.document = {
    addEventListener: (name: string, fn: Listener) => {
      (listeners[name] = listeners[name] || []).push(fn);
    },
  };
  vm.createContext(win);
  vm.runInContext(WATCH_RENDER_JS, win);
  return { win, emit: (name: string) => (listeners[name] || []).forEach((fn) => fn()) };
}

describe('the watch script', () => {
  it('records sitekey and callback from turnstile.render', () => {
    const { win, emit } = sandbox();
    // api.js refuses to load when window.turnstile already exists
    expect('turnstile' in win).toBe(false);
    const rendered: unknown[] = [];
    win.turnstile = {
      render: (c: unknown, p: unknown) => {
        rendered.push([c, p]);
        return 'widget-id';
      },
    };
    emit('load');
    emit('load'); // a second event must not wrap twice
    const cb = () => {};
    expect(win.turnstile.render('#box', { sitekey: KEY, callback: cb })).toBe('widget-id');
    expect(rendered.length).toBe(1);
    expect(win.__ptWidgets.length).toBe(1);
    expect(win.__ptWidgets[0].sitekey).toBe(KEY);
    expect(win.__ptWidgets[0].callback).toBe(cb);
  });

  it('stays out of child frames', () => {
    const win: Record<string, any> = {};
    win.window = win;
    win.top = {};
    win.document = {
      addEventListener: () => {
        throw new Error('should not listen');
      },
    };
    vm.createContext(win);
    vm.runInContext(WATCH_RENDER_JS, win);
    expect(win.__ptWatching).toBeUndefined();
  });
});

interface FakeWidgets {
  list?: unknown[];
  globals?: Record<string, unknown>;
}

/** Fake DOM for injectTokenInPage. With no `list` there is no widget element (explicit render). */
function withDom<T>(widgets: FakeWidgets, recorded: unknown, fn: (made: any[]) => T): T {
  const made: any[] = [];
  const form = { querySelector: () => null, appendChild: (el: unknown) => made.push(el) };
  const g = globalThis as Record<string, any>;
  g.window = { __ptWidgets: recorded, ...(widgets.globals || {}) };
  g.document = {
    querySelectorAll: (sel: string) => (sel.includes('cf-turnstile-response') ? made : widgets.list || []),
    querySelector: () => form,
    createElement: () => ({}),
    body: {},
  };
  try {
    return fn(made);
  } finally {
    delete g.window;
    delete g.document;
  }
}

describe('injectTokenInPage', () => {
  it('runs a recorded closure callback and fills a new input in the form', () => {
    let got: string | null = null;
    withDom({}, [{ sitekey: KEY, callback: (t: string) => { got = t; } }], (made) => {
      const r = injectTokenInPage(TOKEN);
      expect(got).toBe(TOKEN);
      expect(r).toEqual({ inputs: 1, fired: 1, widgets: 0 });
      expect(made.length).toBe(1);
      expect(made[0].name).toBe('cf-turnstile-response');
      expect(made[0].value).toBe(TOKEN);
    });
  });

  it('runs one function once when data-callback and render share it', () => {
    let runs = 0;
    const shared = () => { runs++; };
    const widget = {
      getAttribute: (a: string) => (a === 'data-callback' ? 'onTs' : KEY),
      closest: () => null,
      querySelector: () => ({ value: '' }),
    };
    withDom({ list: [widget], globals: { onTs: shared } }, [{ sitekey: KEY, callback: shared }], () => {
      expect(injectTokenInPage(TOKEN).fired).toBe(1);
      expect(runs).toBe(1);
    });
  });

  it('reports fired 0 when nothing was recorded', () => {
    withDom({}, undefined, () => {
      expect(injectTokenInPage(TOKEN).fired).toBe(0);
    });
  });

  it('keeps going when a callback throws', () => {
    let second = false;
    withDom(
      {},
      [
        { callback: () => { throw new Error('site bug'); } },
        { callback: () => { second = true; } },
      ],
      () => {
        expect(injectTokenInPage(TOKEN).fired).toBe(1);
        expect(second).toBe(true);
      },
    );
  });
});
