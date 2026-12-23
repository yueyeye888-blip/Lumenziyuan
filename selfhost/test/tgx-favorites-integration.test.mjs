import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createTgxFavorites } from '../commerce/tgx-favorites.mjs';

const a = { id: 'alice' };
const b = { id: 'bob' };

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const items = Array.from({length: 50}, (_, i) => ({code: 'sku-' + i}));
  const byCode = new Map(items.map(item => [item.code, item]));
  const supplier = {enabled: true, getCatalog: async () => ({byCode})};
  const config = {db, supplier, readBody: async req => Buffer.from(req.body)};
  const store = createTgxFavorites(config);
  const get = user => store.handle({method: 'GET'}, user);
  const post = (user, code, favorite) => store.handle({
    method: 'POST', body: JSON.stringify({code, favorite, userId: b.id}),
  }, user);
  return {config, store, get, post, items, byCode, supplier};
}

test('TGX favorites persist per authenticated user, independent of request-supplied user IDs', async t => {
  const {config, get, post} = setup(t);
  await post(a, 'sku-6', true);
  await post(a, 'sku-6', true);
  assert.deepEqual(await get(a), {codes:['sku-6']});
  assert.deepEqual(await get(b), {codes:[]});
  await post(b, 'sku-6', true);
  await post(a, 'sku-6', false);
  await post(a, 'sku-6', false);
  assert.deepEqual(await get(a), {codes:[]});
  assert.deepEqual(await createTgxFavorites(config).handle({method:'GET'}, b), {codes:['sku-6']});
  assert.deepEqual(config.db.prepare('SELECT * FROM tgx_favorites').all().map(r => ({...r})),
    [{user_id:'bob', code:'sku-6'}]);
});

test('favorites sort before pagination and never leak into other filters or shared catalog order', async t => {
  const {store, post, items, byCode} = setup(t);
  await post(a,'sku-48',true);
  await post(a,'sku-27',true);
  const initial = items.slice();
  const view = (user, list, only = false) => store.select(user, list, only, byCode);
  const sorted = view(a, items).items;
  assert.deepEqual(sorted.slice(0, 4), [items[27],items[48],items[0],items[1]]);
  assert.equal(new Set(sorted).size, 50);
  assert.deepEqual(view(a, items, true).items, [items[27],items[48]]);
  assert.deepEqual(view(a, items.slice(40), true).items, [items[48]]);
  assert.deepEqual(view(a, items.slice(0, 10), true).items, []);
  assert.deepEqual(view(b, items, true).items, []);
  assert.deepEqual(view(b, items).items, initial);
  assert.deepEqual(items, initial);
});

test('delisted favorites can be removed without fetching inventory or waiting for a supplier', async t => {
  const {store, get, post, byCode, supplier} = setup(t);
  await post(a,'sku-20',true);
  byCode.delete('sku-20');
  assert.deepEqual(store.select(a, [], true, byCode).unavailable, ['sku-20']);
  supplier.enabled = false;
  supplier.getCatalog = () => { throw Error('unexpected request'); };
  await post(a,'sku-20',false);
  assert.deepEqual(await get(a), {codes:[]});
});

test('invalid, unauthorized or unconfirmed writes never create a favorite', async t => {
  const {store, get, post, supplier} = setup(t);
  await assert.rejects(get(null), {status:401});
  await assert.rejects(post({}, 'sku-0', true), {status:401});
  await assert.rejects(store.handle({method:'DELETE'}, a), {status:405});
  await assert.rejects(store.handle({method:'POST',body:'{'}, a), {status:400});
  await assert.rejects(post(a,'sku-1','false'), {status:400});
  await assert.rejects(post(a,'../invalid',true), {status:400});
  await assert.rejects(post(a,'not-in-catalog',true), {status:404});
  supplier.enabled = false;
  await assert.rejects(post(a,'sku-1',true), {status:503});
  assert.deepEqual(await get(a), {codes:[]});
});
