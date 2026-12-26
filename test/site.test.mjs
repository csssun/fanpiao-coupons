import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createSite } from '../server/site.mjs';
import { allowedNetworks } from '../server/phone.mjs';
import { receipt } from '../server/assistant.mjs';
import { isolatedEnv, profile, web } from '../server/paths.mjs';

const loopback = () => ({ address: '127.0.0.1', bits: 32 });
const stub = {
  ttl: 300000,
  async prepare() {
    return { authorized: false, url: 'https://dpurl.cn/EXAMPLE_ONLY', token: 'SENSITIVE_EXAMPLE' };
  },
  wait(signal, started) {
    started();
    return new Promise((ok, no) => signal.addEventListener('abort', () => no(Error('cancelled'))));
  },
  async issue() {
    return receipt({ success: true, coupon_count: 1 });
  },
  async logout() {},
};
async function start(t, opts = {}) {
  const site = createSite({ provider: stub, network: loopback, ...opts });
  site.server.listen(0, '127.0.0.1');
  await once(site.server, 'listening');
  t.after(() => {
    site.pair.stop();
    site.server.close();
    site.server.closeAllConnections();
    site.flow.close();
  });
  const origin = 'http://127.0.0.1:' + site.server.address().port;
  const r = await fetch(origin);
  await r.text();
  const h = r.headers.get('set-cookie');
  assert.match(h, /HttpOnly.*SameSite=Strict/);
  return { ...site, origin, desktop: client(origin, h.split(';')[0]) };
}
function client(origin, cookie = '', sid = randomUUID()) {
  const base = { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'X-Session-Id': sid };
  return {
    base,
    async api(path, data, override = {}) {
      const r = await fetch(origin + '/api/' + path, {
        method: data ? 'POST' : 'GET',
        headers: { ...base, ...override },
        body: data ? JSON.stringify(data) : undefined,
      });
      const response = await r.json();
      return { code: r.status, data: response, cookie: r.headers.get('set-cookie')?.split(';')[0] };
    },
  };
}
test('Main server serves only the public file list, same-origin content and an explicit runtime', async (t) => {
  const { origin } = await start(t);
  const r = await fetch(origin + '/runtime.js');
  assert.match(await r.text(), /"local"/);
  assert.match(r.headers.get('cache-control'), /no-store/);
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  for (const path of [
    '/server/paths.mjs',
    '/.local/ready.json',
    '/unknown',
    '/api/phone/join/me',
    '/test/site.test.mjs',
  ]) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 404);
    await response.text();
  }
  for (const path of ['/app.css', '/mobile.js', '/app.js', '/assets/food.webp', '/vendor/qrcode.js']) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200);
    assert.ok((await response.arrayBuffer()).byteLength > 0);
  }
});
test('User consent, method, owner, browser origin, session, JSON and request size are enforced', async (t) => {
  const { desktop: d, origin, flow } = await start(t);
  for (const headers of [
    { Origin: 'https://example.org' },
    { Origin: 'null' },
    { Cookie: '' },
    { 'X-Session-Id': 'short' },
    { 'X-Forwarded-For': '127.0.0.1' },
    { 'Sec-Fetch-Site': 'cross-site' },
  ]) {
    assert.equal((await d.api('prepare-claim', { consent: true }, headers)).code, 403);
  }
  assert.equal((await d.api('prepare-claim', {})).code, 400);
  assert.equal(
    (await d.api('prepare-claim', { consent: true }, { 'Content-Type': 'text/plain' })).code,
    415
  );
  assert.equal((await d.api('prepare-claim', { dummy: 'x'.repeat(1400) })).code, 413);
  assert.equal((await d.api('issue')).code, 405);
  assert.equal((await d.api('issue', { id: 'fake' })).code, 409);
  assert.equal((await d.api('status')).data.stage, 'idle');
  assert.equal(flow.active, null);
  const r = await fetch(origin + '/api/status');
  assert.equal(r.status, 403);
  await r.text();
});
test('Status always reflects exactly the owner session; cancellation clears pending work', async (t) => {
  const { desktop: d } = await start(t);
  const a = await d.api('prepare-claim', { consent: true });
  assert.equal(a.data.stage, 'waiting');
  assert.doesNotMatch(JSON.stringify(a), /SENSITIVE_EXAMPLE/);
  assert.equal((await d.api('auth-status')).data.id, a.data.id);
  assert.equal((await d.api('auth-status', null, { 'X-Session-Id': randomUUID() })).code, 409);
  assert.equal((await d.api('phone/start', { trusted: true })).code, 409);
  assert.equal((await d.api('cancel', { id: a.data.id })).data.stage, 'idle');
});
test('Demo route cannot see personal API or open any phone listener', async (t) => {
  const { desktop: d, origin, pair } = await start(t, { demo: true });
  assert.match(await (await fetch(origin + '/runtime.js')).text(), /demo/);
  assert.equal((await d.api('status')).code, 404);
  assert.equal((await d.api('phone/start', { trusted: true })).code, 404);
  assert.equal(pair.entry, null);
});
test('Only RFC1918 physical local interfaces selected, prefer Wi-Fi', () => {
  const ip = (address, cidr = 24) => [{ family: 'IPv4', address, cidr: address + '/' + cidr }];
  const nets = allowedNetworks({
    Ethernet: ip('172.16.0.5'),
    WLAN: ip('192.168.0.10'),
    vpn: ip('10.0.0.3'),
    vEthernet: ip('172.16.1.1'),
    public: ip('223.0.0.1'),
    loop: ip('127.0.0.1'),
    unused: ip('172.32.0.4'),
  });
  assert.deepEqual(
    nets.map((x) => x.address),
    ['192.168.0.10', '172.16.0.5']
  );
  assert.equal(allowedNetworks({ lan: ip('10.3.2.1', 8) })[0].bits, 16);
});
test('Without an explicit request and a suitable network, phone access stays off', async (t) => {
  const { pair, desktop: d } = await start(t, { network: () => null });
  assert.equal(pair.entry, null);
  assert.equal((await d.api('phone/start', {})).code, 400);
  assert.equal((await d.api('phone/start', { trusted: true })).code, 409);
  assert.deepEqual((await d.api('phone/info')).data, { mode: 'off' });
  assert.equal(pair.entry, null);
});
test('Only the first explicit phone can pair. Other sessions cannot issue, logout or pair someone else', async (t) => {
  const { desktop: d, pair, flow } = await start(t);
  const link = (await d.api('phone/start', { trusted: true })).data;
  assert.equal(link.mode, 'scan');
  const u = new URL(link.url);
  assert.equal(u.search, '');
  assert.equal((await d.api('phone/info', null, { 'X-Session-Id': randomUUID() })).data.url, undefined);
  const value = new URLSearchParams(u.hash.slice(1)).get('pair');
  assert.ok(value);
  const m = client(u.origin);
  assert.match(await (await fetch(u.origin + '/runtime.js')).text(), /phone/);
  assert.equal((await m.api('status')).code, 403);
  assert.equal((await m.api('phone/join', { pair: 'wrong' })).code, 403);
  const logged = await m.api('phone/join', { pair: value });
  assert.ok(logged.cookie);
  assert.equal(logged.code, 200);
  m.base.Cookie = logged.cookie;
  assert.equal((await m.api('phone/join', { pair: value })).code, 403);
  assert.equal((await m.api('status', undefined, { 'X-Session-Id': randomUUID() })).code, 403);
  assert.equal((await m.api('phone/start', { trusted: true })).code, 403);
  assert.equal((await m.api('reauth', {})).code, 403);
  assert.equal((await d.api('phone/info')).data.mode, 'connected');
  assert.equal((await d.api('phone/info')).data.url, undefined);
  const a = await m.api('prepare-claim', { consent: true });
  assert.equal(a.data.stage, 'waiting');
  assert.equal((await d.api('status')).code, 409);
  assert.equal((await m.api('auth-status')).data.id, a.data.id);
  const s = pair.entry.server;
  assert.equal((await d.api('phone/stop', {})).data.mode, 'off');
  assert.equal(pair.entry, null);
  assert.equal(s.listening, false);
  assert.equal(flow.active, null);
});
test('Unscanned code expires in two minutes; connected phone expires after fifteen', async (t) => {
  const { desktop: d, pair } = await start(t);
  let now = Date.now();
  pair.now = () => now;
  await d.api('phone/start', { trusted: true });
  now += 120000;
  pair.cleanup();
  assert.equal(pair.entry, null);
  const link = (await d.api('phone/start', { trusted: true })).data;
  const u = new URL(link.url);
  const m = client(u.origin);
  assert.equal((await m.api('phone/join', { pair: u.hash.slice(6) })).code, 200);
  now += 899999;
  pair.cleanup();
  assert.ok(pair.entry);
  now++;
  pair.cleanup();
  assert.equal(pair.entry, null);
});
test('Cached authentication still has a single POST to issue and a resettable result', async (t) => {
  let calls = 0;
  const { desktop: d } = await start(t, {
    provider: {
      ...stub,
      prepare: async () => ({ authorized: true }),
      async issue() {
        calls++;
        return receipt({ success: true, coupon_count: 1 });
      },
    },
  });
  const ready = (await d.api('prepare-claim', { consent: true })).data;
  assert.equal(ready.stage, 'authorized');
  assert.equal(calls, 0);
  for (let i = 0; i < 2; i++) {
    const a = await d.api('issue', { id: ready.id });
    assert.equal(a.data.stage, 'done');
    assert.equal(a.data.receipt.count, 1);
  }
  assert.equal(calls, 1);
  assert.equal((await d.api('reauth', { id: ready.id })).data.stage, 'idle');
});
test('A replacement desktop tab can explicitly cancel a lost wait without taking over credentials', async (t) => {
  const { desktop: d, origin, flow } = await start(t);
  const other = client(origin, d.base.Cookie);
  const pending = (await d.api('prepare-claim', { consent: true })).data;
  const conflict = await other.api('status');
  assert.equal(conflict.code, 409);
  assert.equal(conflict.data.canCancelWaiting, true);
  assert.equal(conflict.data.id, undefined);
  assert.equal(conflict.data.url, undefined);
  assert.equal((await other.api('cancel-waiting', {})).code, 409);
  assert.equal(flow.active.id, pending.id);
  assert.equal((await other.api('cancel-waiting', { confirmCancel: true })).data.stage, 'idle');
  assert.equal(flow.active, null);
  assert.equal((await d.api('issue', { id: pending.id })).code, 409);
});
test('Recovery cannot interrupt an already confirmed authorization', async (t) => {
  const {
    desktop: d,
    origin,
    flow,
  } = await start(t, { provider: { ...stub, prepare: async () => ({ authorized: true }) } });
  const other = client(origin, d.base.Cookie);
  await d.api('prepare-claim', { consent: true });
  assert.equal((await other.api('status')).data.canCancelWaiting, undefined);
  assert.equal((await other.api('cancel-waiting', { confirmCancel: true })).code, 409);
  assert.equal(flow.active.stage, 'authorized');
});
test('The runtime receives an isolated home, no unrelated keys, no custom Node launch options', () => {
  const env = isolatedEnv();
  assert.equal(env.HOME, profile);
  assert.equal(env.USERPROFILE, profile);
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.npm_config_ignore_scripts, 'true');
  assert.equal(profile.startsWith(web), false);
});
