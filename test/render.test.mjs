import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { cloudConfig, createRenderSite } from '../server/cloud.mjs';
import { isolatedEnv, personal } from '../server/paths.mjs';
import { receipt } from '../server/assistant.mjs';

const origin = 'https://test-service.onrender.com',
  hostname = new URL(origin).hostname;
const config = cloudConfig({ RENDER_EXTERNAL_HOSTNAME: hostname });
async function start(t, init = {}) {
  const base = path.join(personal, 'tests');
  await mkdir(base, { recursive: true });
  const tmp = await mkdtemp(path.join(base, 'render-'));
  const homes = [],
    release = [],
    count = [];
  let current = Date.now();
  const factory = async (home) => {
    const n = homes.length;
    homes.push(home);
    count[n] = 0;
    assert.notEqual(home, personal);
    assert.equal(isolatedEnv(home).HOME, home);
    await writeFile(path.join(home, 'marker'), String(n));
    return {
      ttl: 300000,
      async prepare() {
        return init.cached
          ? { authorized: true }
          : { authorized: false, url: 'https://dpurl.cn/SIMULATED_ONLY_' + n };
      },
      wait(signal, started) {
        started();
        return new Promise((ok, no) => {
          release[n] = () => ok({ authorized: true });
          signal.addEventListener('abort', () => no(Error('cancelled')));
        });
      },
      async issue() {
        count[n]++;
        const marker = await readFile(path.join(home, 'marker'), 'utf8');
        return receipt({
          success: true,
          coupon_count: 1,
          display_coupons: [{ name: 'Example ' + marker }],
        });
      },
    };
  };
  const app = createRenderSite({ ...config, tempRoot: tmp }, { factory, now: () => current });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(async () => {
    await app.close();
    await rm(tmp, { recursive: true, force: true });
  });
  const port = app.server.address().port;
  async function visit(url, cookie, data, extra = {}) {
    const headers = {
      host: hostname,
      'x-forwarded-proto': 'https',
      'content-type': 'application/json',
      origin,
      'sec-fetch-site': 'same-origin',
      cookie,
      ...extra,
    };
    return new Promise((ok, no) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: url, method: data ? 'POST' : 'GET', headers },
        (r) => {
          let raw = '';
          r.setEncoding('utf8');
          r.on('data', (v) => (raw += v));
          r.on('end', () =>
            ok({
              status: r.statusCode,
              headers: r.headers,
              value: r.headers['content-type'].startsWith('application/json') ? JSON.parse(raw) : raw,
            })
          );
        }
      );
      req.on('error', no);
      req.end(data ? JSON.stringify(data) : undefined);
    });
  }
  async function browser() {
    const first = await visit('/', '');
    const raw = first.headers['set-cookie'][0];
    assert.match(raw, /Secure; HttpOnly; Path=\/; SameSite=Lax/);
    const cookie = raw.split(';')[0],
      sid = randomUUID();
    return {
      cookie,
      sid,
      call: (action, data, headers) =>
        visit('/api/' + action, cookie, data, { 'x-session-id': sid, ...headers }),
    };
  }
  return {
    app,
    visit,
    browser,
    tmp,
    homes,
    count,
    release,
    advance: async (ms) => {
      current += ms;
      await app.sweep();
    },
  };
}
const agree = { consent: true };
test('Render accepts exactly one HTTPS origin and can use injected platform variables', () => {
  assert.equal(config.origin, origin);
  assert.equal(cloudConfig({ RENDER_EXTERNAL_URL: origin + '/' }).host, hostname);
  for (const entry of ['', 'http://example.org', 'https://example.org/path', 'https://a@example.org/'])
    assert.throws(() => cloudConfig({ FANPIAO_PUBLIC_ORIGIN: entry }));
});
test('Render public homepage needs no shared password and creates no account on a visit', async (t) => {
  const { visit, tmp, homes } = await start(t);
  assert.equal(
    (await visit('/healthz', '', null, { host: 'internal', 'x-forwarded-proto': 'http' })).status,
    200
  );
  const page = await visit('/', '');
  assert.equal(page.status, 200);
  assert.match(page.value, /立即领取/);
  assert.doesNotMatch(page.value, /password|访问码/);
  assert.match((await visit('/runtime.js', '')).value, /cloud/);
  assert.deepEqual(await readdir(tmp), []);
  assert.equal(homes.length, 0);
  assert.equal((await visit('/api/phone/start', '', {})).status, 404);
  assert.equal((await visit('/.local/ready.json', '')).status, 404);
  assert.equal((await visit('/', '', null, { host: 'bad.example.org' })).status, 403);
  assert.equal((await visit('/', '', null, { 'x-forwarded-proto': 'http' })).status, 403);
});
test('Two browsers with the same tab identifier have different QR, independent login and receipts; no profile remains', async (t) => {
  const { browser, homes, release, count, tmp } = await start(t);
  const a = await browser(),
    b = await browser();
  assert.notEqual(a.cookie, b.cookie);
  const bCall = (op, data) => b.call(op, data, { 'x-session-id': a.sid });
  const first = (await a.call('prepare-claim', agree)).value;
  const second = (await bCall('prepare-claim', agree)).value;
  assert.equal(first.stage, 'waiting');
  assert.equal(second.stage, 'waiting');
  assert.notEqual(first.url, second.url);
  assert.notEqual(homes[0], homes[1]);
  assert.equal((await bCall('issue', { id: first.id })).status, 409);
  assert.equal((await bCall('cancel', { id: first.id })).status, 409);
  assert.equal((await a.call('prepare-claim', agree)).value.id, first.id);
  release[1]();
  assert.equal((await a.call('auth-status')).value.stage, 'waiting');
  assert.equal((await bCall('status')).value.stage, 'authorized');
  const bResult = (await bCall('issue', { id: second.id })).value;
  assert.equal(bResult.receipt.coupons[0].name, 'Example 1');
  assert.ok(existsSync(homes[0]));
  assert.ok(!existsSync(homes[1]));
  release[0]();
  assert.equal((await a.call('status')).value.stage, 'authorized');
  assert.equal((await a.call('issue', { id: first.id })).value.receipt.coupons[0].name, 'Example 0');
  assert.equal((await a.call('issue', { id: first.id })).value.stage, 'done');
  assert.deepEqual(count, [1, 1]);
  assert.deepEqual(await readdir(tmp), []);
  assert.equal((await bCall('status')).value.id, second.id);
  assert.equal((await a.call('reauth', { id: first.id })).value.stage, 'idle');
  assert.equal((await bCall('status')).value.stage, 'done');
});
test('No login reuse if an upstream provider unexpectedly reports cached authorization', async (t) => {
  const { browser, tmp, count } = await start(t, { cached: true });
  const a = await browser();
  const response = await a.call('prepare-claim', agree);
  assert.equal(response.value.code, 'AUTH');
  assert.equal(response.value.stage, 'failed');
  assert.equal((await a.call('issue', { id: response.value.id })).status, 409);
  assert.deepEqual(count, [0]);
  assert.deepEqual(await readdir(tmp), []);
});
test('Timeout, explicit cancellation and a server restart remove isolated state', async (t) => {
  const { browser, tmp, advance } = await start(t);
  const a = await browser(),
    b = await browser();
  const first = (await a.call('prepare-claim', agree)).value;
  await b.call('prepare-claim', agree);
  assert.equal((await readdir(tmp)).length, 2);
  assert.equal((await a.call('cancel', { id: first.id })).value.stage, 'idle');
  assert.equal((await readdir(tmp)).length, 1);
  await advance(300001);
  assert.equal((await b.call('status')).value.stage, 'expired');
  assert.deepEqual(await readdir(tmp), []);
  await advance(40000);
  assert.equal((await b.call('status')).value.stage, 'idle');
});
test('No account operations from an unrelated browser origin, invalid cookie or missing consent', async (t) => {
  const { browser, homes } = await start(t);
  const a = await browser();
  assert.equal(
    (await a.call('prepare-claim', agree, { origin: 'https://different.example.org' })).status,
    403
  );
  assert.equal((await a.call('prepare-claim', agree, { cookie: '' })).status, 403);
  assert.equal((await a.call('prepare-claim', agree, { cookie: a.cookie + 'X' })).status, 403);
  assert.equal((await a.call('prepare-claim', {})).status, 400);
  assert.equal(homes.length, 0);
  assert.equal((await a.call('status')).value.stage, 'idle');
});
test('Only two active preparations on the smallest instance, a slot is freed on cancellation', async (t) => {
  const { browser } = await start(t);
  const a = await browser(),
    b = await browser(),
    c = await browser();
  const [first, second] = await Promise.all([
    a.call('prepare-claim', agree),
    b.call('prepare-claim', agree),
  ]);
  assert.equal(first.value.stage, 'waiting');
  assert.equal(second.value.stage, 'waiting');
  assert.equal((await c.call('prepare-claim', agree)).status, 429);
  await b.call('cancel', { id: second.value.id });
  assert.equal((await c.call('prepare-claim', agree)).value.stage, 'waiting');
});
test('Reissue only the pending visitor QR even at capacity. Late old callbacks cannot affect the new one', async (t) => {
  const { browser, advance, homes, tmp, release, count } = await start(t);
  const a = await browser(),
    b = await browser();
  const first = (await a.call('prepare-claim', agree)).value;
  const other = (await b.call('prepare-claim', agree)).value;
  const renew = { ...agree, renewId: first.id };
  assert.equal((await a.call('prepare-claim', renew)).status, 429);
  assert.equal((await a.call('auth-status')).value.url, first.url);
  await advance(3001);
  assert.equal((await b.call('prepare-claim', renew)).status, 409);
  assert.equal((await a.call('prepare-claim', { renewId: first.id })).status, 400);
  const second = (await a.call('prepare-claim', renew)).value;
  assert.equal(second.stage, 'waiting');
  assert.notEqual(first.url, second.url);
  assert.notEqual(second.id, first.id);
  assert.equal(existsSync(homes[0]), false);
  assert.equal((await readdir(tmp)).length, 2);
  release[0]();
  assert.equal((await a.call('prepare-claim', renew)).status, 409);
  assert.equal((await a.call('issue', { id: first.id })).status, 409);
  assert.equal((await a.call('cancel', { id: first.id })).status, 409);
  assert.equal((await a.call('auth-status')).value.url, second.url);
  assert.equal((await b.call('auth-status')).value.url, other.url);
  assert.deepEqual(count, [0, 0, 0]);
  release[2]();
  assert.equal((await a.call('issue', { id: second.id })).value.stage, 'done');
  assert.deepEqual(count, [0, 0, 1]);
});
test('A renewal cannot undo an authorization that has already arrived or issue twice', async (t) => {
  const { browser, homes, release, count } = await start(t);
  const a = await browser();
  const first = (await a.call('prepare-claim', agree)).value;
  release[0]();
  const renew = { ...agree, renewId: first.id };
  assert.equal((await a.call('prepare-claim', renew)).value.stage, 'authorized');
  assert.equal((await a.call('issue', { id: first.id })).value.stage, 'done');
  assert.equal((await a.call('prepare-claim', renew)).value.stage, 'done');
  assert.deepEqual(count, [1]);
  assert.equal(homes.length, 1);
});
test('Late helper cache is cleaned up without removing the new visitor or unrelated files', async (t) => {
  const { browser, advance, homes, tmp } = await start(t);
  const a = await browser();
  const first = (await a.call('prepare-claim', agree)).value;
  await advance(3200);
  await a.call('prepare-claim', { ...agree, renewId: first.id });
  await mkdir(homes[0]);
  const keep = path.join(tmp, 'visitor-unrelated');
  await mkdir(keep);
  await advance(11000);
  assert.equal(existsSync(homes[0]), false);
  assert.equal(existsSync(homes[1]), true);
  assert.equal(existsSync(keep), true);
});
