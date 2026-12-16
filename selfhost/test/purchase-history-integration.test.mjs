import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { listPurchaseHistory, purchaseDetail } from '../commerce/purchase-history.mjs';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  const remote = new DatabaseSync(':memory:');
  const mf = {
    async getD1Database() {
      return {
        prepare(sql) {
          const statement = remote.prepare(sql);
          return {
            async all() { return { results: statement.all() }; },
            bind(...args) {
              return { async all() { return { results: statement.all(...args) }; } };
            },
          };
        },
      };
    },
  };
  t.after(() => { db.close(); remote.close(); });
  return { db, remote, mf };
}

test('purchase history uses only owner-scoped metadata across local and D1 orders', async t => {
  const { db, remote, mf } = fixture(t);
  remote.exec(`
    CREATE TABLE esim_purchase_orders(id TEXT, user_id TEXT, status TEXT, amount INT, lines TEXT, created_at TEXT);
    CREATE TABLE esim_renewal_lines(id TEXT, user_id TEXT, plan_name TEXT, status TEXT, amount INT, created_at TEXT);
    CREATE TABLE warehouse_inventory(id TEXT, product_name TEXT, claimed_at TEXT, email_status TEXT,
      claimed_by_user_id TEXT, status TEXT, encrypted_value TEXT, recipient_email TEXT);
    CREATE TABLE warehouse_allocation_items(id TEXT, order_id TEXT);
    CREATE TABLE address_orders(request_no TEXT, user_id TEXT, template_name TEXT, status TEXT, created_at TEXT, subject_name TEXT);

    INSERT INTO esim_purchase_orders VALUES
      ('esim-order', 'owner', 'ready', 85000, '[{"name":"5 GB eSIM","count":2,"costRaw":99999,"payload":"private-marker"}]', '2026-12-06 00:00:00'),
      ('other-esim', 'other', 'ready', 10000, '[{"name":"other-person","count":1}]', '2026-12-06 00:00:00');
    INSERT INTO esim_renewal_lines VALUES ('renewal', 'owner', 'Data renewal', 'succeeded', 25000, '2026-12-05T00:00:00Z');
    INSERT INTO warehouse_inventory VALUES
      ('stock-a', 'Stock product', '2026-12-04T00:00:00Z', 'accepted', 'owner', 'claimed', 'private-marker', 'private-marker'),
      ('stock-b', 'Stock product', '2026-12-04T00:00:00Z', 'accepted', 'owner', 'claimed', 'private-marker', 'private-marker'),
      ('old-stock', 'Legacy product', '2026-12-03T00:00:00Z', 'pending', 'owner', 'claimed', 'private-marker', 'private-marker'),
      ('other-stock', 'other-person', '2026-12-03T00:00:00Z', 'accepted', 'other', 'claimed', 'private-marker', 'private-marker');
    INSERT INTO warehouse_allocation_items VALUES
      ('stock-a','stock:owner:00000000-0000-0000-0000-000000000001'),
      ('stock-b','stock:owner:00000000-0000-0000-0000-000000000001');
    INSERT INTO address_orders VALUES
      ('ADDR-test', 'owner', 'Address template', 'delivered', '2026-12-02T00:00:00Z', 'private-marker'),
      ('other-address', 'other', 'other-person', 'delivered', '2026-12-02T00:00:00Z', 'private-marker');
  `);
  db.exec(`
    CREATE TABLE stock_orders(id TEXT, user_id TEXT, state TEXT, unit_raw INT, quantity INT);
    CREATE TABLE wallet_entries(reference TEXT, user_id TEXT, delta INT, note TEXT, created_at INT);
    CREATE TABLE archive_downloads(receipt TEXT, user_id TEXT, state TEXT);
    CREATE TABLE address_bills(id TEXT, request_no TEXT, user_id TEXT, state TEXT);
    CREATE TABLE tgx_orders(id TEXT, request_no TEXT, user_id TEXT, commodity_name TEXT, status TEXT,
      quantity INT, created_at INT, secret TEXT, total_price_raw INT);

    INSERT INTO stock_orders VALUES ('stock:owner:00000000-0000-0000-0000-000000000001', 'owner', 'fulfilled', 20000, 2);
    INSERT INTO archive_downloads VALUES ('private-marker','owner','complete'),('other-receipt','other','complete');
    INSERT INTO address_bills VALUES ('address-bill', 'ADDR-test', 'owner', 'spent');
    INSERT INTO wallet_entries VALUES
      ('spend:template-download:private-marker', 'owner', -50000, '模版下载 · Template product', 1796079600000),
      ('spend:template-download:other-receipt', 'owner', -50000, 'other-person', 1796079600000),
      ('spend:address-bill', 'owner', -100000, 'Bank charge', 1796166000000);
    INSERT INTO tgx_orders VALUES
      ('digital-id','DIGITAL-test','owner','Digital product','delivered',3,1796688000,'private-marker',50000),
      ('other-id','OTHER-test','other','other-person','delivered',1,1796688000000,'private-marker',50000);
  `);

  const result = await listPurchaseHistory({ db, mf, userId: 'owner' });
  assert.equal(result.nextCursor, null);
  assert.deepEqual(result.unavailable, []);
  assert.equal(result.records.length, 7);
  assert.deepEqual(result.records.map(row => row.createdAt), result.records.map(row => row.createdAt).sort().reverse());
  assert.doesNotMatch(JSON.stringify(result), /private-marker|other-person|costRaw|stock:owner:/);
  assert.deepEqual(result.records.find(row => row.kind === 'esim_purchase'), {
    id: 'esim-order', name: '5 GB eSIM', quantity: 2, amountRaw: 85000, status: 'ready',
    category: 'esim', kind: 'esim_purchase', createdAt: '2026-12-06T00:00:00.000Z',
  });
  assert.equal(result.records.find(row => row.name === 'Stock product').amountRaw, 40000);
  assert.equal(result.records.find(row => row.name === 'Legacy product').amountRaw, null);
  assert.equal(result.records.find(row => row.id === 'ADDR-test').amountRaw, 100000);
  assert.equal(result.records.find(row => row.kind === 'template_download').amountRaw, 50000);
  assert.equal(result.records.find(row => row.kind === 'digital_order').id, 'DIGITAL-test');

  for (const record of result.records) {
    const detail = await purchaseDetail({ db, mf, userId: 'owner', id: record.id, kind: record.kind });
    assert.deepEqual(detail.record, record);
    assert.doesNotMatch(JSON.stringify(detail), /private-marker|other-person|costRaw|stock:owner:/);
    await assert.rejects(purchaseDetail({ db, mf, userId: 'other', id: record.id, kind: record.kind }), { status: 404 });
  }
  const directory = new Map([['owner', { email: 'original@example.invalid', name: 'Selected user' }]]);
  const adminPage = await listPurchaseHistory({ db, mf, directory, userId: 'admin', q: 'ORIGinal@' });
  assert.deepEqual(adminPage.records.map(r => r.id), result.records.map(r => r.id));
  const everyone = await listPurchaseHistory({ db, mf, directory, userId: 'admin' });
  assert.equal(everyone.records.length, 11);
  assert.deepEqual(everyone.unavailable, []);
  for (const record of everyone.records) {
    const detail = await purchaseDetail({ db, mf, directory, userId: 'admin', buyerId: record.buyer.id,
      id: record.id, kind: record.kind });
    assert.deepEqual(detail.record, record);
    if (record.name === 'Stock product') assert.equal(detail.delivered, 2);
    assert.doesNotMatch(JSON.stringify(detail), /private-marker|costRaw|stock:owner:/);
  }

  const filtered = await listPurchaseHistory({ db, mf, userId: 'owner', category: 'warehouse' });
  assert.equal(filtered.records.length, 2);
  assert.ok(filtered.records.every(row => row.category === 'warehouse'));
});

test('purchase history paginates equal timestamps across sources and tolerates older schemas', async t => {
  const { db, remote, mf } = fixture(t);
  remote.exec(`
    CREATE TABLE esim_purchase_orders(id TEXT, user_id TEXT, status TEXT, amount INT, lines TEXT, created_at TEXT);
    CREATE TABLE address_orders(request_no TEXT, user_id TEXT, template_name TEXT, status TEXT, created_at TEXT);
    CREATE TABLE warehouse_inventory(id TEXT, product_name TEXT, claimed_at TEXT, email_status TEXT,
      claimed_by_user_id TEXT, status TEXT);
    INSERT INTO address_orders VALUES ('ADDR-cursor','owner','Address','queued','2026-12-01 00:00:00');
    INSERT INTO warehouse_inventory VALUES ('legacy','Legacy product','2026-12-01T00:00:00Z','pending','owner','claimed');
  `);
  const insert = remote.prepare('INSERT INTO esim_purchase_orders VALUES (?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < 51; i++) {
    insert.run(`esim-${String(i).padStart(2, '0')}`, 'owner', 'ready', 10000, '[]', '2026-12-01T00:00:00.000Z');
  }
  const input = { db, mf, userId: 'owner' };
  const first = await listPurchaseHistory(input);
  const middle = await listPurchaseHistory({ ...input, cursor: first.nextCursor });
  const last = await listPurchaseHistory({ ...input, cursor: middle.nextCursor });
  assert.deepEqual([first.records.length, middle.records.length, last.records.length], [25, 25, 3]);
  assert.deepEqual(first.unavailable, []);
  assert.equal(last.nextCursor, null);
  const ids = [...first.records, ...middle.records, ...last.records].map(row => row.id);
  assert.equal(ids.length, new Set(ids).size);
  assert.equal(ids[0], 'ADDR-cursor');
  assert.ok(ids.includes('legacy'));
  await assert.rejects(listPurchaseHistory({ ...input, category: 'esim', cursor: first.nextCursor }), { status: 400 });
  await assert.rejects(listPurchaseHistory({ ...input, userId: '' }), { status: 401 });
});

test('digital metadata remains available when the wallet and remote sources are unavailable', async t => {
  const { db, mf } = fixture(t);
  db.exec(`
    CREATE TABLE tgx_orders(id TEXT, request_no TEXT, user_id TEXT, commodity_name TEXT, status TEXT,
      quantity INT, created_at INT, secret TEXT);
    INSERT INTO tgx_orders VALUES
      ('digital-id','DIGITAL-test','owner','Digital product','paid',3,1796688000000,'private-marker');
  `);
  mf.getD1Database = async () => { throw new Error('fixture unavailable'); };

  const result = await listPurchaseHistory({ db, mf, userId: 'owner' });
  assert.deepEqual(result.unavailable, ['esim', 'warehouse', 'address']);
  assert.equal(result.records[0].id, 'DIGITAL-test');
  assert.equal(result.records[0].status, 'processing');
  assert.doesNotMatch(JSON.stringify(result), /private-marker/);
});

test('admin and personal history bind pagination, charges and details to the correct buyer', async t => {
  const { db, mf } = fixture(t);
  db.exec(`CREATE TABLE tgx_orders(id TEXT, user_id TEXT, user_email TEXT, request_no TEXT, commodity_name TEXT,
    category_name TEXT, supplier_trade_no TEXT, quantity INT, status TEXT, created_at INT, updated_at INT, secret TEXT);
    CREATE TABLE wallet_entries(reference TEXT, user_id TEXT, delta INT);
    INSERT INTO wallet_entries VALUES ('spend:tgx:id1','b',-45000),('spend:tgx:id0','b',-99000);`);
  const insert = db.prepare(`INSERT INTO tgx_orders VALUES(?,?,?,?,'Product','Subscription',?,2,'delivered',
    1796688000,1796688025000,'private-marker')`);
  for (let n = 0; n < 54; n++) {
    const buyer = n % 2 === 0 ? 'a' : 'b';
    insert.run('id'+n, buyer, buyer+'@example.invalid', 'public-'+Math.floor(n/2), 'trade-'+n);
  }
  const directory = new Map([['a',{ email:'a@example.invalid',name:'张三', password:'private-marker' }]]);
  const scope = { db, mf, userId: 'admin', directory };
  const first = await listPurchaseHistory(scope);
  const second = await listPurchaseHistory({ ...scope, cursor:first.nextCursor });
  const last = await listPurchaseHistory({ ...scope, cursor:second.nextCursor });
  assert.equal(new Set([...first.records, ...second.records, ...last.records].map(r => r.id + ':' + r.buyer.id)).size,54);
  assert.equal(last.nextCursor, null);
  assert.equal((await listPurchaseHistory({ ...scope, q:'张三' })).records.length,25);
  assert.equal((await listPurchaseHistory({ ...scope, q:'b@example' })).records[0].buyer.id,'b');
  assert.equal((await listPurchaseHistory({ ...scope, q:'TRADE-20' })).records.length,1);
  assert.equal((await listPurchaseHistory({ ...scope, q:'%' })).records.length,0);
  await assert.rejects(listPurchaseHistory({ ...scope, q:'张三', cursor:first.nextCursor }), { status:400 });
  await assert.rejects(listPurchaseHistory({ db, mf, userId:'admin', cursor:first.nextCursor }), { status:400 });
  const order = { kind:'digital_order', id:'public-0' };
  const detail = await purchaseDetail({ ...scope,...order,buyerId:'b' });
  assert.equal(detail.tradeNo,'trade-1');
  assert.equal(detail.record.amountRaw,45000);
  assert.equal(detail.productType,'Subscription');
  assert.equal(detail.updatedAt,'2026-12-08T00:00:25.000Z');
  assert.equal(detail.record.buyer.email,'b@example.invalid');
  const mine = await purchaseDetail({ db,mf,userId:'a',...order });
  assert.equal(mine.record.amountRaw,null);
  assert.equal(mine.tradeNo,'trade-0');
  assert.ok(!('buyer' in mine.record));
  assert.doesNotMatch(JSON.stringify([mine,detail,first]), /private-marker/);
  await assert.rejects(purchaseDetail({ db,mf,userId:'a',...order,buyerId:'b' }),{ status:404 });
  await assert.rejects(purchaseDetail({ ...scope,...order }),{ status:404 });
  await assert.rejects(purchaseDetail({ db,mf,userId:'a',kind:'__proto__', id:'public-0' }),{ status:404 });
});

test('eSIM details associate cards by order, supplier and owner and separate renewal snapshots', async t => {
  const { db, remote, mf } = fixture(t);
  remote.exec(`
    CREATE TABLE esim_purchase_orders(id TEXT, user_id TEXT, status TEXT, amount INT, lines TEXT, created_at TEXT,
      order_no TEXT, updated_at TEXT);
    CREATE TABLE resource_ownership(resource_id TEXT, supplier TEXT, owner_user_id TEXT, order_no TEXT);
    CREATE TABLE esim_renewal_lines(id TEXT, user_id TEXT, plan_name TEXT, amount INT, status TEXT, created_at TEXT,
      batch_id TEXT, resource_id TEXT, masked_iccid TEXT, receipt TEXT, expires_at TEXT, total_volume INT, total_duration INT);
    INSERT INTO resource_ownership VALUES
      ('A','eSIMAccess','owner','SUPPLIER'), ('B','eSIMAccess','owner','SUPPLIER'),
      ('C','eSIMAccess','other','SUPPLIER'), ('D','Other','owner','SUPPLIER'), ('E','eSIMAccess','owner','OTHER');
    INSERT INTO esim_purchase_orders VALUES
      ('p','owner','ready',80000,'[{"name":"Test","count":2,"priceRaw":40000,"costRaw":20000,"packageCode":"PKG"}]',
      '2026-12-06 12:00:00','SUPPLIER','2026-12-06 13:00:00');
    INSERT INTO esim_renewal_lines VALUES
      ('r','owner','Test',40000,'succeeded','2026-12-10 15:00:00','batch','B','••••9021','receipt',
       '2027-01-10T01:00:00+08:00',1234,30);
  `);
  const params = { db, mf, userId:'owner' };
  const purchase = await purchaseDetail({ ...params,kind:'esim_purchase',id:'p' });
  assert.deepEqual(purchase.resourceIds,['A','B']);
  assert.equal(purchase.updatedAt,'2026-12-06T13:00:00.000Z');
  assert.deepEqual(purchase.lines,[{ name:'Test',count:2,unitRaw:40000,packageCode:'PKG' }]);
  const renewal = await purchaseDetail({ ...params,kind:'esim_renewal',id:'r' });
  assert.deepEqual(renewal.resourceIds,['B']);
  assert.equal(renewal.expiresAt,'2027-01-09T17:00:00.000Z');
  assert.equal(renewal.receipt,'receipt');
  assert.equal(renewal.totalVolume,1234);
  assert.equal(renewal.maskedIccid,'••••9021');
  assert.equal((await listPurchaseHistory({ ...params,q:'supplier' })).records.length,1);
  assert.equal((await listPurchaseHistory({ ...params,q:'RECEIPT' })).records[0].id,'r');
  await assert.rejects(purchaseDetail({ ...params, userId:'other',kind:'esim_purchase',id:'p' }),{status:404});
});
