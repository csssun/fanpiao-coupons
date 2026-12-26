import test from 'node:test';
import assert from 'node:assert/strict';
import { receipt } from '../server/assistant.mjs';
const win = { ok: true, success: true, coupon_count: 3 };
test('Display discounts in the upstream order and distinguish total count from sample rows', () => {
  const data = receipt({
    ...win,
    count_str: '外卖券 3 张',
    display_coupons: [{ name: '餐饮', discount_info: '满20减5', valid_period: '当日有效' }],
    coupons: [{ name: '其他' }],
  });
  assert.equal(data.count, 3);
  assert.equal(data.state, 'won');
  assert.equal(data.summary, '外卖券 3 张');
  assert.deepEqual(data.coupons, [{ name: '餐饮', discount: '满20减5', period: '当日有效', note: '' }]);
});
test('Cents are converted only when the direct display string is missing', () => {
  const data = receipt({ ...win, coupons: [{ couponName: '外卖', couponValue: 1450, priceLimit: 3000 }] });
  assert.equal(data.coupons[0].discount, '满30元减14.5元');
  assert.equal(receipt(win).coupons.length, 0);
});
test('An empty result does not invent any coupon or receipt', () => {
  for (const v of [
    { ...win, coupon_count: 0 },
    { ...win, coupon_count: -2 },
    { success: true },
    { code: 1014, success: false },
    { code: 1014, coupons: [{}] },
  ]) {
    const d = receipt(v);
    assert.equal(d.count, 0);
    assert.equal(d.state, 'empty');
    assert.deepEqual(d.coupons, []);
  }
});
test('Cached and previously received coupons are not counted as new', () => {
  for (const raw of [
    { ...win, cached: true },
    { code: 1014, cached: true },
    { error: 'ALREADY_RECEIVED' },
  ]) {
    const data = receipt(raw);
    assert.equal(data.count, 0);
    assert.equal(data.state, 'already');
  }
});
test('Known errors separate expired login, busy and uncertain outcomes', () => {
  for (const code of [401, '401', 403, 'NO_TOKEN'])
    assert.throws(() => receipt({ code }), { code: 'RETRY' });
  for (const code of [429, 509, '50200']) assert.throws(() => receipt({ code }), { code: 'BUSY' });
  for (const raw of [{}, { ok: false, success: true, coupon_count: 1 }, { success: false }, { code: 9999 }])
    assert.throws(() => receipt(raw), { code: 'RESULT' });
});
test('Only a confirmed channel contributes to the count and fallback list', () => {
  const partial = receipt({
    a: { ...win, coupons: [{ name: 'a' }] },
    b: { code: 509, coupons: [{ name: 'b' }] },
  });
  assert.deepEqual(
    partial.channels.map((c) => c.state),
    ['won', 'busy']
  );
  assert.equal(partial.count, 3);
  assert.equal(partial.coupons.length, 1);
  assert.equal(receipt({ a: win, b: win }).count, 6);
  assert.equal(receipt({ a: win, b: { ...win, cached: true } }).count, 3);
});
test('Discard private and unexpected fields, raw messages and links', () => {
  const data = receipt({
    ...win,
    token: 'KEEP_PRIVATE',
    url: 'KEEP_PRIVATE',
    message: 'KEEP_PRIVATE',
    count_str: 'token:KEEP_PRIVATE',
    display_coupons: [
      {
        device_token: 'KEEP_PRIVATE',
        name: 'https://example.org/KEEP_PRIVATE',
        note: 'Bearer KEEP_PRIVATE',
      },
    ],
  });
  assert.doesNotMatch(JSON.stringify(data), /KEEP_PRIVATE/);
});
