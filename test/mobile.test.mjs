import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/mobile.js';
import { checkedLink } from '../server/assistant.mjs';
const { isMobile, insideMeituan, toScheme, authTarget, controller } = globalThis.FanpiaoMobile;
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
function mobile(throws = false, inside = false) {
  const ctx = { timers: new Set(), hidden: false, visits: [], hints: 0 };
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
    inside,
    hint() {
      ctx.hints++;
    },
  });
  ctx.elapse = () => [...ctx.timers].forEach((fn) => fn());
  return ctx;
}
test('Timeout and platform rejection show a hint without opening a second copy', () => {
  for (const immediate of [false, true]) {
    const x = mobile(immediate);
    x.app.launch(example);
    x.elapse();
    x.elapse();
    assert.deepEqual(x.visits, [toScheme(example)]);
    assert.equal(x.hints, 1);
    assert.equal(x.timers.size, 0);
  }
});
test('The Meituan browser uses the actual HTTPS grant and never calls itself', () => {
  for (const userAgent of [
    'Android Meituan/12.14.2',
    'iPhone meituan 12.0',
    'Android;com.sankuai.meituan/12',
  ])
    assert.equal(insideMeituan({ userAgent }), true);
  assert.equal(insideMeituan({ userAgent: 'Mobile Safari' }), false);
  const x = mobile(false, true);
  x.app.launch(example);
  x.elapse();
  assert.deepEqual(x.visits, [example]);
});
test('Explicit web recovery uses only this validated attempt', () => {
  const x = mobile();
  assert.throws(() => x.app.launch('https://example.org/', true));
  x.app.launch(example, true);
  assert.deepEqual(x.visits, [example]);
});
test('Going to Meituan and returning cannot cause another launch', () => {
  const x = mobile();
  x.app.launch(example);
  x.hidden = true;
  x.app.leave();
  x.hidden = false;
  x.elapse();
  assert.equal(x.visits.length, 1);
  assert.equal(x.hints, 0);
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
  assert.equal(x.hints, 0);
});
test('Rapid double taps do not replay a URL. Stale timers cannot affect a replacement', () => {
  const x = mobile();
  x.app.launch(example);
  const old = [...x.timers][0];
  x.app.launch(example);
  assert.deepEqual(x.visits, [toScheme(example)]);
  x.app.stop();
  x.app.launch(example + '2');
  old();
  assert.equal(x.hints, 0);
  assert.equal(x.timers.size, 1);
  x.elapse();
  assert.deepEqual(x.visits, [toScheme(example), toScheme(example + '2')]);
  assert.equal(x.hints, 1);
});
