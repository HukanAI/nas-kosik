// Ověří čtení Kupi.cz naživo i výpočty. Spuštění: node test/cteni.mjs
import assert from 'node:assert/strict';
globalThis.Deno = { env: { get: () => 'https://test.supabase.co' }, serve() {} };
const f = await import('../supabase/functions/slevy/index.ts');
const T = '2026-12-30';
assert.deepEqual(f.parseValidity('do neděle 3. 1.', T), { from: null, to: '2027-01-03' });
assert.deepEqual(f.parseValidity('so 2. 1. – út 5. 1.', T), { from: '2027-01-02', to: '2027-01-05' });
assert.deepEqual(f.parseValidity('zítra končí', '2026-12-31'), { from: null, to: '2027-01-01' });
assert.deepEqual(f.parseValidity('do čtvrtka 31. 12.', '2027-01-01'), { from: null, to: '2026-12-31' });
assert.deepEqual(f.parseValidity('aktuální', T), { from: null, to: null });
assert.deepEqual(f.parseUnitPrice('9,16 Kč / 100 g'), { value: 91.6, unit: 'kg' });
assert.deepEqual(f.parseUnitPrice('3,47 Kč / 1 dávka'), { value: 3.47, unit: 'dávka' });
assert.equal(f.pushHostAllowed('https://web.push.apple.com/x'), true);
assert.equal(f.pushHostAllowed('https://fcm.googleapis.com.zly.cz/x'), false);
assert.equal(f.pushMessage([1, 2].map(() => ({ name: 'Máslo', price: 19.9, shop: 'Penny' }))).title, '2 nové slevy');
await Promise.all(['máslo', 'šunka', 'prací gel', 'rýže', 'xyzqwv'].map(async (q) => {
  const offers = await f.searchKupi(q);
  if (q === 'xyzqwv') return assert.equal(offers.length, 0);
  assert.ok(offers.length > 3, q);
  for (const o of offers) assert.ok(o.id && o.name && o.shop && o.price > 0 && o.link.startsWith('https://www.kupi.cz/'), JSON.stringify(o));
  console.log(q, offers.length, 'akcí, bez data:', offers.filter((o) => !o.to).length, 'bez ceny za jednotku:', offers.filter((o) => !o.unit_price).length, [...new Set(offers.map((o) => o.shop))].join(', '));
  if (q === 'máslo') console.log(offers.slice(0, 2));
}));
console.log('OK');
