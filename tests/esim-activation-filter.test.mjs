import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

// Exercise the exact source and the shipped client/SSR predicates, without
// loading React, contacting the supplier, or using any real customer data.
const files = [
  '../app/page.tsx',
  '../selfhost/dist/client/_next/static/chunks/page-Ci9TnZt7.js',
  '../selfhost/dist/server/ssr/_next/static/page-VMOTd35u.js',
];
const now = Date.parse('2030-01-01T00:00:00Z');
const day = 86_400_000;
const iso = (days) => new Date(now + days * day).toISOString();
class FixedDate extends Date {
  static now() { return now; }
}
const card = (id, overrides = {}) => ({
  esimTranNo: id,
  packageName: `Fixture ${id}`,
  esimStatus: 'GOT_RESOURCE',
  smdpStatus: 'RELEASED',
  activeType: 1,
  activateTime: null,
  expiredTime: iso(10),
  orderUsage: 0,
  ...overrides,
});

function helper(source, name) {
  const match = source.match(new RegExp(`(function ${name}\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n\\})`));
  assert.ok(match, `Missing ${name}`);
  return match[1].replace(/: PurchaseHistoryItem|: number/g, '');
}

function filter(source, sourceTs, cards, status, showArchived = false, resourceQuery = '') {
  const functions = `${helper(source, 'esimPendingActivation')}\n${helper(source, 'esimExpiresWithin')}`;
  let block;
  if (sourceTs) {
    const start = source.indexOf('  const currentItems = decoratedItems.filter(');
    const end = source.indexOf('  const renewableItems =', start);
    assert.ok(start >= 0 && end > start, 'Missing source history filter');
    block = `${source.slice(start, end)}\nvisibleItems.map(item => item.esimTranNo);`;
  } else {
    const start = source.indexOf('currentItems=S.filter(item=>!item.archivedAt),');
    const end = source.indexOf(',w=currentItems.filter(', start);
    assert.ok(start >= 0 && end > start, 'Missing compiled history filter');
    block = `const ${source.slice(start, end)}; C.map(item=>item.esimTranNo);`;
  }
  const result = runInNewContext(`${functions}\n${block}`, {
    Date: FixedDate,
    decoratedItems: cards,
    S: cards,
    status,
    d: status,
    resourceQuery,
    p: resourceQuery,
    showArchived,
  });
  return Array.from(result);
}

for (const file of files) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  const sourceTs = file.endsWith('.tsx');
  test(`pending activation distinguishes unactivated plans in ${file}`, () => {
    const cards = [
      card('new'),
      card('downloaded', { smdpStatus: 'DOWNLOAD', activeType: 2 }),
      card('installed', { smdpStatus: 'INSTALLATION', activeType: 2 }),
      card('onboard', { smdpStatus: 'ENABLED', activeType: 2, eid: 'fixture-eid' }),
      card('no-date', { expiredTime: null }),
      card('known-activation', { activateTime: iso(-1) }),
      card('active-zero', { esimStatus: 'IN_USE', smdpStatus: 'ENABLED' }),
      card('usage-reported', { orderUsage: 1 }),
      card('depleted', { esimStatus: 'USED_UP' }),
      card('pending-order', { esimStatus: 'GETTING_RESOURCE' }),
      card('canceled', { esimStatus: 'CANCEL' }),
      card('suspended', { esimStatus: 'SUSPENDED' }),
      card('revoked', { esimStatus: 'REVOKE' }),
      card('expired-unused', { esimStatus: 'UNUSED_EXPIRED' }),
      card('expired-used', { esimStatus: 'USED_EXPIRED' }),
      card('expired-date', { expiredTime: iso(-1) }),
      card('expired-now', { expiredTime: iso(0) }),
      card('bad-date', { expiredTime: 'not a timestamp' }),
      card('disabled', { smdpStatus: 'DISABLED' }),
      card('deleted', { smdpStatus: 'DELETED' }),
      card('revoked-profile', { smdpStatus: 'REVOKED' }),
      card('revoked-profile-alias', { smdpStatus: 'REVOKE' }),
    ];
    assert.deepEqual(filter(source, sourceTs, cards, 'pending_activation'), [
      'new', 'downloaded', 'installed', 'onboard', 'no-date',
    ]);
  });

  test(`archive, watchlist, expiry and search still compose in ${file}`, () => {
    const cards = [
      card('archived', { archivedAt: iso(-1) }),
      card('watched', { watchedAt: iso(-1) }),
      card('temporary', { availabilityStatus: 'temporary_unavailable' }),
      card('near', { expiredTime: iso(5) }),
      card('later', { expiredTime: iso(6) }),
      card('past', { esimStatus: 'UNUSED_EXPIRED', expiredTime: iso(-1) }),
      card('used', { esimStatus: 'USED_UP', orderUsage: 1024 }),
      card('active', { esimStatus: 'IN_USE', activateTime: iso(-1), expiredTime: iso(2) }),
    ];
    assert.deepEqual(filter(source, sourceTs, cards, 'all'), cards.filter(item => !item.archivedAt).map(item => item.esimTranNo));
    assert.deepEqual(filter(source, sourceTs, cards, 'pending_activation'), ['watched', 'temporary', 'near', 'later']);
    assert.deepEqual(filter(source, sourceTs, cards, 'pending_activation', true), ['archived']);
    assert.deepEqual(filter(source, sourceTs, cards, 'pending_activation', false, 'NEAR'), ['near']);
    assert.deepEqual(filter(source, sourceTs, cards, 'watching'), ['watched']);
    assert.deepEqual(filter(source, sourceTs, cards, 'temporary_unavailable'), ['temporary']);
    assert.deepEqual(filter(source, sourceTs, cards, 'expiring5'), ['near', 'active']);
    assert.deepEqual(filter(source, sourceTs, cards, 'USED_EXPIRED'), ['past']);
    assert.deepEqual(filter(source, sourceTs, cards, 'USED_UP'), ['used']);
  });

  test(`resource-status dropdown has only the requested options in ${file}`, () => {
    const pattern = sourceTs ? /label="资源状态"\s+options=\{\[([\s\S]*?)\]\}/ : /label:`资源状态`,options:\[([^\]]+)\]/;
    const block = source.match(pattern)?.[1];
    assert.ok(block, 'Missing resource-state dropdown');
    const values = [...block.matchAll(/value:\s*["`]([^"`]+)["`]/g)].map(match => match[1]);
    assert.deepEqual(values, ['all', 'temporary_unavailable', 'pending_activation', 'expiring5', 'watching', 'USED_UP', 'USED_EXPIRED']);
    assert.match(block, /label:\s*["`]待激活["`]/);
  });
}

test('pending activation has a bilingual localization', () => {
  const locale = readFileSync(new URL('../selfhost/commerce/ui/locale-data.js', import.meta.url), 'utf8');
  assert.match(locale, /^待激活\|Pending activation$/m);
});
