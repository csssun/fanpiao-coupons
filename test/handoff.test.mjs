// Run the actual client in cloud mode with a minimal in-memory DOM. No network or real authorization.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { setImmediate as flush } from 'node:timers/promises';
import '../public/mobile.js';

const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const first = 'https://dpurl.cn/EXAMPLE_FIRST',
  second = 'https://dpurl.cn/EXAMPLE_RENEW';
const waiting = (url, id = 'one', ttl = 290000) => ({
  stage: 'waiting',
  id,
  url,
  expiresAt: 1000000 + ttl,
  serverNow: 1000000,
});
function view(agent = 'Android Mobile') {
  const elements = new Map(),
    listeners = new Map(),
    timers = new Map(),
    navigations = [],
    codes = [],
    calls = [];
  let response = { stage: 'idle' };
  function element(tag) {
    const children = [],
      classes = new Set();
    return {
      tag,
      children,
      classList: {
        toggle() {},
        add: (v) => classes.add(v),
        remove: (v) => classes.delete(v),
        contains: (v) => classes.has(v),
      },
      append(...values) {
        children.push(...values);
      },
      replaceChildren(...values) {
        children.length = 0;
        children.push(...values);
      },
      querySelector: () => element('span'),
      setAttribute() {},
      removeAttribute() {},
      addEventListener() {},
      getContext: () => ({ fillRect() {} }),
      get firstChild() {
        return children[0];
      },
      find(key) {
        if (this.id === key) return this;
        for (const child of children) {
          const result = child?.find?.(key);
          if (result) return result;
        }
      },
    };
  }
  const get = (id) => {
    if (['remaining', 'renewAuth', 'appHint'].includes(id)) return get('content').find(id);
    if (!elements.has(id)) elements.set(id, element('div'));
    return elements.get(id);
  };
  const listen = (name, fn) => listeners.set(name, fn);
  const doc = {
    hidden: false,
    body: element('body'),
    getElementById: get,
    createElement: element,
    createElementNS: (_, tag) => element(tag),
    createTextNode: (v) => v,
    addEventListener: listen,
  };
  const window = {
    FP_RUNTIME: 'cloud',
    FanpiaoMobile: globalThis.FanpiaoMobile,
    addEventListener: listen,
    qrcode: () => ({
      addData: (url) => codes.push(url),
      make() {},
      getModuleCount: () => 1,
      isDark: () => false,
    }),
  };
  const set = (fn, ms) => {
    timers.set(fn, ms);
    return fn;
  };
  const clear = (fn) => timers.delete(fn);
  runInNewContext(source, {
    window,
    document: doc,
    navigator: { userAgent: agent },
    location: { search: '', assign: (url) => navigations.push(url) },
    crypto: globalThis.crypto,
    URLSearchParams,
    AbortController,
    requestAnimationFrame: () => {},
    setTimeout: set,
    setInterval: set,
    clearTimeout: clear,
    clearInterval: clear,
    async fetch(path, opts) {
      calls.push({ path, body: opts.body && JSON.parse(opts.body), signal: opts.signal });
      const answer =
        path === '/api/issue' ? { stage: 'issuing', id: JSON.parse(opts.body).id } : await response;
      return { ok: true, json: async () => ({ ...answer }) };
    },
  });
  return {
    get,
    doc,
    calls,
    navigations,
    codes,
    fire: (name) => listeners.get(name)(),
    reply(value) {
      response = value;
    },
    async advance(ms) {
      for (const [fn, time] of [...timers])
        if (time === ms) {
          clear(fn);
          fn();
        }
      await flush();
    },
    async start(url = first, ttl) {
      await flush();
      response = waiting(url, 'one', ttl);
      await get('claimBtn').onclick();
    },
  };
}
test('Native launch, browser return and late status after renewal cannot reopen the first URL', async () => {
  const v = view();
  await v.start();
  await v.advance(2500);
  assert.deepEqual(v.navigations, [globalThis.FanpiaoMobile.toScheme(first)]);
  let finish;
  v.reply(
    new Promise((ok) => {
      finish = ok;
    })
  );
  await v.advance(3000);
  const stale = v.calls.at(-1);
  assert.equal(stale.path, '/api/auth-status');
  v.doc.hidden = true;
  v.fire('visibilitychange');
  assert.ok(stale.signal.aborted);
  assert.ok(v.get('content').classList.contains('check-pending'));
  v.doc.hidden = false;
  v.fire('pageshow');
  v.fire('visibilitychange');
  v.fire('focus');
  v.reply(waiting(first));
  await v.advance(60);
  assert.equal(v.calls.filter((c) => c.path === '/api/auth-status').length, 2);
  assert.equal(v.navigations.length, 1);
  assert.equal(v.get('content').classList.contains('check-pending'), false);
  v.reply(waiting(second, 'two'));
  v.get('renewAuth').onclick();
  await flush();
  assert.equal(v.calls.at(-1).body.renewId, 'one');
  finish(waiting(first));
  await flush();
  assert.deepEqual(v.navigations, [first, second].map(globalThis.FanpiaoMobile.toScheme));
  v.reply({ stage: 'authorized', id: 'two' });
  v.fire('focus');
  await v.advance(60);
  assert.equal(v.calls.filter((c) => c.path === '/api/issue').length, 1);
  assert.equal(v.calls.at(-1).body.id, 'two');
});
test('Desktop redraws on a changed link even under the same ID. Rechecks do not issue or launch', async () => {
  const v = view('Desktop');
  await v.start();
  await v.advance(3000);
  assert.deepEqual(v.codes, [first]);
  v.reply(waiting(second));
  await v.advance(3000);
  assert.deepEqual(v.codes, [first, second]);
  assert.equal(v.navigations.length, 0);
  assert.equal(v.calls.filter((c) => c.path === '/api/issue').length, 0);
});
test('An expired reply cannot create either a native launch or a scannable code', async () => {
  for (const agent of ['Android', 'Desktop']) {
    const v = view(agent);
    await v.start(first, -1);
    assert.equal(v.get('badge').textContent, '已过期');
    assert.equal(v.navigations.length + v.codes.length, 0);
  }
});
test('A reload inside Meituan can restore a pending request without recursing into the app', async () => {
  const v = view('iPhone Meituan/12.0');
  await v.start();
  v.fire('pageshow');
  await v.advance(60);
  assert.deepEqual(v.navigations, [first]);
  assert.ok(v.get('renewAuth'));
});
