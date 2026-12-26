import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/mobile.js';
import { checkedLink } from '../server/assistant.mjs';
const { isMobile, toScheme, authTarget, controller } = globalThis.FanpiaoMobile;
const example = 'https://dpurl.cn/EXAMPLE_ONLY';

test('Android, iOS, iPad and desktop detection', () => {
  for (const userAgent of ['Android 15', 'iPhone', 'iPad', 'Mobile Safari'])
    assert.equal(isMobile({ userAgent }), true);
  assert.equal(isMobile({ platform: 'MacIntel', maxTouchPoints: 5 }), true);
  assert.equal(isMobile({ userAgentData: { mobile: true } }), true);
  assert.equal(isMobile({ userAgent: 'Mozilla (Windows NT 10.0)', maxTouchPoints: 5 }), false);
});
test('Scheme opens the specific, once-encoded Meituan authorization', () => {
  for (const url of [example, 'https://passport.meituan.com/useraccount/agentauth?test=1&sample=ab%2Fcd']) {
    const u = new URL(toScheme(url));
    assert.equal(u.protocol, 'imeituan:');
    assert.equal(u.host, 'www.meituan.com');
    assert.equal(u.pathname, '/web');
    assert.deepEqual([...u.searchParams], [['url', url]]);
    assert.equal(authTarget(url), checkedLink(url));
  }
});
test('Both sides refuse foreign origins, unrelated paths, untrusted schemes and fragments', () => {
  for (const raw of [
    'javascript:1',
    '//dpurl.cn/EXAMPLE_ONLY',
    'http://dpurl.cn/NOPE',
    'https://dpurl.cn.example.org/testing',
    'https://a@dpurl.cn/TEST',
    example + '?redirect=1',
    example + '#1',
    example + '/extra',
    'https://dpurl.cn:1234/test',
    'https://passport.meituan.com/other',
    'https://www.meituan.com/',
    null,
  ]) {
    assert.throws(() => authTarget(raw));
    assert.throws(() => toScheme(raw));
    assert.throws(() => checkedLink(raw));
  }
});
function mobile(throws = false) {
  const ctx = { timers: new Set(), hidden: false, visits: [], targets: [] };
  ctx.app = controller({
    set(fn, ms) {
      assert.equal(ms, 2500);
      ctx.timers.add(fn);
      return fn;
    },
    clear(fn) {
      ctx.timers.delete(fn);
    },
    hidden: () => ctx.hidden,
    visit(url) {
      ctx.visits.push(url);
      if (throws) throw Error('blocked');
    },
    fallback(url) {
      ctx.targets.push(url);
    },
  });
  ctx.elapse = () => [...ctx.timers].forEach((fn) => fn());
  return ctx;
}
test('Visible page tries one specific HTTPS fallback if the scheme is blocked', () => {
  for (const immediate of [false, true]) {
    const x = mobile(immediate);
    x.app.launch(example);
    assert.deepEqual(x.visits, [toScheme(example)]);
    x.elapse();
    x.elapse();
    assert.deepEqual(x.targets, [example]);
    assert.equal(x.timers.size, 0);
  }
});
test('Going to Meituan and returning cannot cause another launch', () => {
  const x = mobile();
  x.app.launch(example);
  x.hidden = true;
  x.app.leave();
  x.hidden = false;
  x.elapse();
  assert.equal(x.visits.length, 1);
  assert.equal(x.targets.length, 0);
  assert.equal(x.timers.size, 0);
});
test('Never launch from background. Opening QR, cancel, expiry or completion can cancel a pending redirect', () => {
  const x = mobile();
  x.hidden = true;
  x.app.launch(example);
  x.hidden = false;
  assert.equal(x.visits.length, 0);
  x.app.launch(example);
  x.app.stop();
  x.elapse();
  assert.equal(x.targets.length, 0);
});
test('Repeated explicit tap retains only the latest fallback', () => {
  const x = mobile();
  x.app.launch(example);
  x.app.launch(example + '2');
  x.elapse();
  assert.deepEqual(x.targets, [example + '2']);
});
