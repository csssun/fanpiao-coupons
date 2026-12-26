import test from 'node:test';
import assert from 'node:assert/strict';
import { ClaimError, receipt } from '../server/assistant.mjs';
import { ClaimFlow } from '../server/flow.mjs';

const consent = { consent: true };
function deferred() {
  let done, fail;
  const promise = new Promise((ok, no) => {
    done = ok;
    fail = no;
  });
  return { promise, done, fail };
}
function fake(custom = {}) {
  const wait = deferred(),
    calls = { prepare: 0, wait: 0, issue: 0, logout: 0 };
  const received = receipt({ ok: true, success: true, coupon_count: 1 });
  let now = 100000;
  const provider = {
    ttl: 300000,
    async prepare() {
      calls.prepare++;
      return { authorized: false, url: 'https://dpurl.cn/EXAMPLE_ONLY' };
    },
    wait(signal) {
      calls.wait++;
      signal.addEventListener('abort', () => wait.fail(new Error()));
      return wait.promise;
    },
    async issue() {
      calls.issue++;
      return received;
    },
    async logout() {
      calls.logout++;
    },
    ...custom,
  };
  const flow = new ClaimFlow(provider, () => now);
  return {
    flow,
    wait,
    calls,
    received,
    provider,
    tick: (ms) => {
      now += ms;
      flow.cleanup();
    },
  };
}
test('No consent, no work. Opening or reading the page cannot issue', async () => {
  const { flow, calls } = fake();
  assert.deepEqual(flow.status('a'), { stage: 'idle' });
  await assert.rejects(flow.prepare('a', {}), { code: 'CONFIRM' });
  await assert.rejects(flow.issue('a', 'guess'), { code: 'STALE' });
  assert.deepEqual(Object.values(calls), [0, 0, 0, 0]);
});
test('One pending link, one poll, separate tabs, one authenticated result even on repeated issue calls', async () => {
  const { flow, wait, calls, received } = fake();
  const t = await flow.prepare('a', consent);
  assert.equal(t.stage, 'waiting');
  assert.equal(t.expiresAt - t.serverNow, 300000);
  assert.deepEqual(await flow.prepare('a', consent), t);
  assert.throws(() => flow.status('b'), { code: 'OTHER' });
  await assert.rejects(flow.issue('a', t.id), { code: 'STALE' });
  await assert.rejects(flow.prepare('b', consent), { code: 'OTHER' });
  wait.done({ authorized: true, token: 'EXAMPLE_PRIVATE' });
  await flow.active.pending;
  assert.deepEqual(flow.status('a'), { id: t.id, stage: 'authorized' });
  await assert.rejects(flow.issue('a', 'other'), { code: 'STALE' });
  const first = flow.issue('a', t.id),
    duplicate = flow.issue('a', t.id);
  assert.equal((await duplicate).stage, 'issuing');
  assert.deepEqual((await first).receipt, received);
  assert.equal((await flow.issue('a', t.id)).stage, 'done');
  assert.deepEqual(Object.values(calls), [1, 1, 1, 0]);
  assert.deepEqual(flow.status('b'), { stage: 'idle' });
  assert.equal((await flow.reset('a', t.id)).stage, 'idle');
});
test('A currently valid local authorization skips QR, still requires a user request', async () => {
  const { flow, calls } = fake({ prepare: async () => ({ authorized: true }) });
  const t = await flow.prepare('a', consent);
  assert.equal(t.stage, 'authorized');
  assert.equal(calls.wait, 0);
  assert.equal(calls.issue, 0);
  assert.equal((await flow.issue('a', t.id)).stage, 'done');
  assert.equal(calls.issue, 1);
});
test('Cancel before authentication aborts the waiter and cannot issue later', async () => {
  const { flow, wait, calls } = fake();
  const t = await flow.prepare('a', consent);
  const sig = flow.active.controller.signal;
  assert.deepEqual(await flow.reset('a', t.id), { stage: 'idle' });
  assert.equal(sig.aborted, true);
  wait.done({ authorized: true });
  await assert.rejects(flow.issue('a', t.id), { code: 'STALE' });
  assert.equal(calls.issue, 0);
  assert.equal(calls.logout, 0);
});
test('Refresh cannot race a preparation, and logout cannot interrupt an issue', async () => {
  const ready = deferred(),
    issue = deferred();
  const { flow, received } = fake({ prepare: () => ready.promise, issue: () => issue.promise });
  const initial = flow.prepare('a', consent);
  const preparing = await flow.prepare('a', consent);
  assert.equal(preparing.stage, 'preparing');
  await assert.rejects(flow.reset('a', preparing.id, true), { code: 'STALE' });
  ready.done({ authorized: true });
  const t = await initial;
  assert.equal(t.id, preparing.id);
  const entry = flow.issue('a', t.id);
  await assert.rejects(flow.reset('a', t.id, true), { code: 'STALE' });
  issue.done(received);
  await entry;
  assert.equal((await flow.reset('a', t.id, true)).stage, 'idle');
});
test('Expire QR, destroy its URL, reject late auth and purge the dead record', async () => {
  const { flow, tick, calls } = fake();
  const t = await flow.prepare('a', consent);
  tick(300000);
  await flow.active.pending;
  assert.deepEqual(flow.status('a'), { id: t.id, stage: 'expired' });
  assert.equal(flow.active.url, undefined);
  await assert.rejects(flow.issue('a', t.id), { code: 'STALE' });
  assert.equal(calls.issue, 0);
  tick(30001);
  assert.equal(flow.status('a').stage, 'idle');
});
test('Respect an earlier supplied deadline and reject a stale URL immediately', async () => {
  const { flow, tick } = fake({ prepare: async () => ({ url: 'EXAMPLE', expiresAt: 101000 }) });
  const t = await flow.prepare('a', consent);
  assert.equal(t.expiresAt, 101000);
  tick(1001);
  assert.equal(flow.status('a').stage, 'expired');
  tick(3000);
  assert.equal((await flow.prepare('a', consent)).stage, 'expired');
});
test('Successful login without a returning page expires. No background redemption', async () => {
  const { flow, wait, tick, calls } = fake();
  await flow.prepare('a', consent);
  wait.done({ authorized: true });
  await flow.active.pending;
  tick(120001);
  assert.equal(flow.status('a').stage, 'expired');
  assert.equal(calls.issue, 0);
});
test('Busy and uncertain responses are held, with no automatic retries', async () => {
  for (const [code, ms] of [
    ['BUSY', 60000],
    ['RESULT', 30000],
  ]) {
    const { flow, tick } = fake({
      prepare: async () => ({ authorized: true }),
      issue: async () => {
        throw new ClaimError(code);
      },
    });
    const a = await flow.prepare('x', consent);
    const b = await flow.issue('x', a.id);
    assert.equal(b.stage, 'failed');
    assert.equal(b.code, code);
    tick(ms - 1);
    await assert.rejects(flow.prepare('x', consent), { code: 'BUSY' });
    tick(2);
    const c = await flow.prepare('x', consent);
    assert.notEqual(c.id, a.id);
  }
});
test('Unexpected errors cannot expose raw data. Explicit logout drops local state', async () => {
  const { flow, calls } = fake({
    prepare: async () => {
      throw Error('DO_NOT_DISCLOSE');
    },
  });
  const t = await flow.prepare('a', consent);
  assert.equal(t.stage, 'failed');
  assert.doesNotMatch(JSON.stringify(t), /DO_NOT_DISCLOSE/);
  await flow.reset('a', t.id, true);
  assert.equal(calls.logout, 1);
  assert.equal(flow.status('a').stage, 'idle');
  await assert.rejects(flow.reset('a', null, true), { code: 'BUSY' });
});
