import { createHash } from 'node:crypto';
import { fault } from './wallet.mjs';

const pageSize = 25;
const categories = ['all', 'esim', 'warehouse', 'template', 'address', 'digital', 'estonia'];
const epochMs = field => `CAST(round((julianday(${field}) - 2440587.5) * 86400000) AS INTEGER)`;
const unixMs = field => `CASE WHEN ${field} BETWEEN 1 AND 9999999999 THEN ${field} * 1000 ELSE ${field} END`;
const amount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const name = (value, fallback) => typeof value === 'string' && value.trim() ? value.trim() : fallback;
const iso = value => Number.isFinite(value) && Number.isFinite(new Date(value).getTime())
  ? new Date(value).toISOString() : null;
const notFound = () => fault(404, '未找到购买记录。');
const stockDelivery = row => {
  if (row.undelivered) return 'delivery_failed';
  if (row.unconfirmed) return 'delivery_uncertain';
  return row.delivered === row.quantity ? 'delivered' : 'claimed';
};

function purchaseLines(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter(item => item && typeof item === 'object').map(item => ({
      name: name(item.name, ''), count: amount(item.count) || 0,
      packageCode: name(item.packageCode, null), unitRaw: amount(item.priceRaw),
    }));
  } catch {}
  return [];
}

function presentPurchase(row) {
  const items = purchaseLines(row.lines);
  const names = [...new Set(items.map(item => item.name).filter(Boolean))];
  const quantity = items.reduce((sum, item) => sum + item.count, 0);
  return {
    name: name(names.join('、'), 'eSIM 套餐'),
    quantity: Number.isSafeInteger(quantity) && quantity > 0 ? quantity : 1,
    amountRaw: ['allocating', 'ready'].includes(row.status) ? amount(row.amount) : null,
    status: ['preparing', 'submitting'].includes(row.status) ? 'uncertain' : row.status,
  };
}

const digitalStatus = new Map([
  ['delivered', 'delivered'], ['fulfilled', 'delivered'], ['completed', 'delivered'], ['ready', 'delivered'],
  ['pending', 'processing'], ['paid', 'processing'], ['ordered', 'processing'], ['processing', 'processing'],
  ['failed', 'failed'], ['rejected', 'failed'], ['refunded', 'refunded'],
  ['cancelled', 'cancelled'], ['canceled', 'cancelled'],
]);

// Column names are all fixed below. Older deployments lack some optional metadata.
// Only project order fields, never supplier response bodies, download tokens or inventory contents.
const sources = [
  {
    category: 'esim', kind: 'esim_purchase', table: 'esim_purchase_orders',
    query: ({ col }) => `SELECT id AS sortKey, user_id AS ownerId, ${col('user_email')} AS account,
      status, amount, lines, ${col('order_no')} AS reference, ${epochMs('created_at')} AS createdMs,
      ${epochMs(col('updated_at'))} AS updatedMs FROM esim_purchase_orders`,
    present: presentPurchase,
    async details(row, store) {
      let resourceIds = [];
      if (row.reference && store.tables.has('resource_ownership')) {
        const owned = await store.read(`SELECT resource_id FROM resource_ownership
          WHERE supplier='eSIMAccess' AND order_no=? AND owner_user_id=? ORDER BY resource_id`,
          [row.reference, row.ownerId]);
        resourceIds = owned.map(card => card.resource_id);
      }
      return { orderNo: row.reference, lines: purchaseLines(row.lines), resourceIds };
    },
  },
  {
    category: 'esim', kind: 'esim_renewal', table: 'esim_renewal_lines',
    query: ({ col }) => `SELECT id AS sortKey, user_id AS ownerId, ${col('user_email')} AS account,
      plan_name AS name, status, amount, ${epochMs('created_at')} AS createdMs, ${epochMs(col('updated_at'))} AS updatedMs,
      ${col('batch_id')} AS reference, ${col('resource_id')} AS resourceId, ${col('card_label')} AS cardLabel,
      ${col('masked_iccid')} AS maskedIccid, ${col('receipt')} AS receipt, ${epochMs(col('expires_at'))} AS expiryMs,
      ${col('total_volume')} AS volume, ${col('total_duration')} AS duration FROM esim_renewal_lines`,
    present: row => ({
      name: name(row.name, 'eSIM 续费'), quantity: 1,
      amountRaw: row.status === 'succeeded' ? amount(row.amount) : null, status: row.status,
    }),
    details: row => ({
      batchId: row.reference, cardLabel: row.cardLabel, maskedIccid: row.maskedIccid,
      resourceIds: row.resourceId ? [row.resourceId] : [], receipt: row.receipt,
      expiresAt: iso(row.expiryMs), totalVolume: amount(row.volume), totalDuration: amount(row.duration),
    }),
  },
  {
    category: 'warehouse', kind: 'warehouse_claim', table: 'warehouse_inventory',
    query: ({ tables, col }) => {
      const mapped = tables.has('warehouse_allocation_items');
      const order = mapped ? 'a.order_id' : 'NULL';
      return `SELECT CASE WHEN ${order} IS NULL THEN i.id ELSE substr(${order}, -36) END AS sortKey,
        i.claimed_by_user_id AS ownerId, MIN(${col('claimed_by_email')}) AS account, ${order} AS stockOrder,
        MIN(i.product_name) AS name, MIN(${col('batch_id')}) AS reference, MIN(${col('country')}) AS country,
        MIN(${col('recipient_email')}) AS recipient, MAX(${epochMs('i.claimed_at')}) AS createdMs,
        COUNT(*) AS quantity, SUM(CASE WHEN i.email_status IN ('accepted','sent','delivered') THEN 1 ELSE 0 END) AS delivered,
        SUM(CASE WHEN i.email_status='failed' THEN 1 ELSE 0 END) AS undelivered,
        SUM(CASE WHEN i.email_status IN ('unknown','sending') THEN 1 ELSE 0 END) AS unconfirmed
        FROM warehouse_inventory i ${mapped ? 'LEFT JOIN warehouse_allocation_items a ON a.id=i.id' : ''}
        WHERE i.status='claimed' GROUP BY ownerId, sortKey, stockOrder`;
    },
    present: (row, local) => {
      const order = row.stockOrder ? local.stockCharge?.get(row.stockOrder, row.ownerId) : null;
      return {
        name: name(row.name, '库存商品'), quantity: row.quantity,
        amountRaw: order?.quantity === row.quantity ? amount(order.unit_raw * order.quantity) : null,
        status: stockDelivery(row),
      };
    },
    details: row => ({
      batchId: row.reference, country: row.country, delivered: row.delivered, failed: row.undelivered,
      recipient: maskedEmail(row.recipient),
    }),
  },
  {
    category: 'template', kind: 'template_download', table: 'archive_downloads', local: true,
    query: ({ col }) => `SELECT 'template-' || printf('%020d', w.rowid) AS sortKey, w.user_id AS ownerId,
      NULL AS account, w.note AS name, d.state AS status, -w.delta AS amount, w.created_at AS createdMs,
      ${col('item_id')} AS reference, ${col('bytes')} AS bytes, ${col('next_byte')} AS downloaded
      FROM wallet_entries w JOIN archive_downloads d
      ON w.reference='spend:template-download:' || d.receipt AND d.user_id=w.user_id WHERE w.delta<=0`,
    present: row => ({
      name: name(row.name?.replace(/^模[版板]下载\s*·\s*/, ''), '模板下载'),
      quantity: 1, amountRaw: amount(row.amount), status: row.status,
    }),
    details: row => ({ itemId: row.reference, bytes: amount(row.bytes), downloaded: amount(row.downloaded) }),
  },
  {
    category: 'address', kind: 'address_order', table: 'address_orders',
    query: ({ col }) => `SELECT request_no AS sortKey, user_id AS ownerId, ${col('user_email')} AS account,
      template_name AS name, status, ${epochMs('created_at')} AS createdMs, ${epochMs(col('updated_at'))} AS updatedMs,
      ${col('template_id')} AS reference, ${col('recipient_email')} AS recipient FROM address_orders`,
    present: (row, local) => ({
      name: name(row.name, '地址生成订单'), quantity: 1, status: row.status,
      amountRaw: amount(local.addressCharge?.get(row.sortKey, row.ownerId)?.amount),
    }),
    details: row => ({ itemId: row.reference, recipient: maskedEmail(row.recipient) }),
  },
  {
    category: 'digital', kind: 'digital_order', table: 'tgx_orders', local: true,
    query: ({ col }) => `SELECT COALESCE(NULLIF(request_no, ''), id) AS sortKey, user_id AS ownerId,
      ${col('user_email')} AS account, id AS localId, commodity_name AS name, quantity, status,
      ${unixMs('created_at')} AS createdMs, ${unixMs(col('updated_at'))} AS updatedMs,
      ${col('category_name')} AS productType, ${col('supplier_trade_no')} AS reference FROM tgx_orders`,
    present: (row, local) => ({
      name: name(row.name, '数字商品'), quantity: row.quantity,
      amountRaw: amount(local.digitalCharge?.get('spend:tgx:' + row.localId, row.ownerId)?.amount),
      status: digitalStatus.get(row.status) ?? 'unknown',
    }),
    details: row => ({ productType: row.productType, tradeNo: row.reference }),
  },
  {
    category: 'estonia', kind: 'gg_line', table: 'gg_orders', local: true,
    query: () => `SELECT id AS sortKey, user_id AS ownerId, NULL AS account, NULL AS reference,
      amount, quantity, created_at AS createdMs, 'delivered' AS status FROM gg_orders
      UNION ALL SELECT id,user_id,NULL,NULL,NULL,1,created_at,CASE state WHEN 'pending' THEN 'processing' ELSE 'failed' END
      FROM gg_openings WHERE state!='delivered'`,
    present: row => ({ name: '爱沙尼亚手机号', quantity: row.quantity, amountRaw: amount(row.amount), status: row.status }),
    details: row => ({ orderNo: row.sortKey }),
  },
];

function maskedEmail(value) {
  const match = typeof value === 'string' && /^(.)(?:[^@]*)@([^@\s]+)$/.exec(value);
  return match ? match[1] + '•••@' + match[2] : null;
}

async function openStore(database, local) {
  async function read(sql, args = []) {
    const statement = database.prepare(sql);
    if (local) return statement.all(...args);
    return (await (args.length ? statement.bind(...args) : statement).all()).results;
  }
  const tables = new Set((await read("SELECT name FROM sqlite_master WHERE type='table'")).map(row => row.name));
  async function query(source) {
    if (!tables.has(source.table) || (source.kind === 'template_download' && !tables.has('wallet_entries'))) return null;
    const columns = new Set((await read(`PRAGMA table_info(${source.table})`)).map(row => row.name));
    return source.query({ tables, col: field => columns.has(field) ? field : 'NULL' });
  }
  return { tables, query, read };
}

async function openSources({ mf, db }) {
  const local = await openStore(db, true);
  let remote;
  const table = name => local.tables.has(name);
  return {
    store: source => source.local ? local : remote ??= mf.getD1Database('DB').then(d1 => openStore(d1, false)),
    stockCharge: table('stock_orders')
      ? db.prepare("SELECT unit_raw,quantity FROM stock_orders WHERE id=? AND user_id=? AND state='fulfilled'") : null,
    digitalCharge: table('wallet_entries')
      ? db.prepare('SELECT -delta AS amount FROM wallet_entries WHERE reference=? AND user_id=? AND delta<=0') : null,
    addressCharge: table('address_bills') && table('wallet_entries')
      ? db.prepare(`SELECT -w.delta AS amount FROM address_bills b JOIN wallet_entries w
        ON w.reference='spend:' || b.id AND w.user_id=b.user_id
        WHERE b.request_no=? AND b.user_id=? AND b.state='spent' AND w.delta<=0`) : null,
  };
}

// Pass a directory only after the route has verified administrator access. Never serialize identity objects.
function recordFor(source, row, local, directory) {
  const account = directory?.get(row.ownerId);
  return {
    id: row.sortKey, ...source.present(row, local), category: source.category, kind: source.kind,
    createdAt: iso(row.createdMs),
    ...(directory && { buyer: {
      id: row.ownerId, email: name(row.account, account?.email || null), name: name(account?.name, null),
    } }),
  };
}

function readCursor(filter, cursor) {
  if (!cursor) return null;
  try {
    if (!/^[A-Za-z0-9_-]{1,1536}$/.test(cursor)) throw Error();
    const [scope, time, rank, key, owner] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (scope !== filter || !Number.isSafeInteger(time) || !iso(time) ||
        !Number.isInteger(rank) || !sources[rank] ||
        typeof key !== 'string' || !key.length || key.length > 300 ||
        typeof owner !== 'string' || !owner.length || owner.length > 300) throw Error();
    return { time, rank, key, owner };
  } catch {
    throw fault(400, '购买记录分页无效，请重新加载。');
  }
}

function queryPage(sql, owner, source, cursor, search, matches) {
  const { rank } = source;
  const where = ['createdMs IS NOT NULL', 'ownerId IS NOT NULL'];
  const args = [];
  if (owner !== null) {
    where.push('ownerId=?');
    args.push(owner);
  }
  if (search) {
    const buyer = matches ? " OR instr(lower(account),?)>0 OR ownerId IN (SELECT value FROM json_each(?))" : '';
    const fields = ['sortKey', 'reference'];
    if (source.kind === 'esim_renewal') fields.push('receipt', 'resourceId');
    where.push('(' + fields.map(field => `instr(lower(${field}),?)>0`).join(' OR ') + buyer + ')');
    args.push(...fields.map(() => search));
    if (matches) args.push(search, JSON.stringify(matches));
  }
  if (cursor) {
    if (rank === cursor.rank) {
      where.push('(createdMs,sortKey COLLATE BINARY,ownerId COLLATE BINARY) < (?,?,?)');
      args.push(cursor.time, cursor.key, cursor.owner);
    } else {
      where.push(rank < cursor.rank ? 'createdMs <= ?' : 'createdMs < ?');
      args.push(cursor.time);
    }
  }
  return {
    sql: `SELECT * FROM (${sql}) WHERE ${where.join(' AND ')}
      ORDER BY createdMs DESC, sortKey COLLATE BINARY DESC, ownerId COLLATE BINARY DESC LIMIT ?`,
    args: [...args, pageSize + 1],
  };
}

const compare = (a,b) => Buffer.compare(Buffer.from(b), Buffer.from(a));
const listOrder = (a,b) => b.time - a.time || b.rank - a.rank || compare(a.key,b.key) || compare(a.owner,b.owner);

export async function listPurchaseHistory({ mf, db, userId, directory, category = 'all', cursor, q = '' }) {
  if (!userId) throw fault(401, '请先登录。');
  if (!categories.includes(category)) throw fault(400, '购买记录分类无效。');
  if (typeof q !== 'string' || q.length > 254) throw fault(400, '搜索内容过长。');
  const search = q.trim().toLowerCase();
  const filter = createHash('sha256').update(JSON.stringify([userId, !!directory, category, search])).digest('base64url');
  const boundary = readCursor(filter, cursor);
  const matches = directory && search ? [...directory].filter(([id, account]) =>
    [id, account.name, account.email].some(value => value?.toLowerCase().includes(search))).map(([id]) => id) : null;
  const selected = sources.map((source, rank) => ({ ...source, rank })).filter(source =>
    category === 'all' || category === source.category);
  const local = await openSources({ mf, db });
  const results = await Promise.allSettled(selected.map(async source => {
    const store = await local.store(source);
    const base = await store.query(source);
    if (!base) return [];
    const page = queryPage(base, directory ? null : userId, source, boundary, search, matches);
    const rows = await store.read(page.sql, page.args);
    return rows.map(row => ({
      time: row.createdMs, key: row.sortKey, owner: row.ownerId, rank: source.rank,
      record: recordFor(source, row, local, directory),
    }));
  }));
  const found = results.flatMap(result => result.status === 'fulfilled' ? result.value : []).sort(listOrder);
  const entries = found.slice(0, pageSize);
  const last = entries.at(-1);
  return {
    records: entries.map(entry => entry.record),
    nextCursor: found.length > pageSize
      ? Buffer.from(JSON.stringify([filter, last.time, last.rank, last.key, last.owner])).toString('base64url')
      : null,
    unavailable: [...new Set(results.flatMap((result, i) =>
      result.status === 'rejected' ? [selected[i].category] : []))],
  };
}

export async function purchaseDetail({ mf, db, userId, directory, buyerId, kind, id }) {
  if (!userId) throw fault(401, '请先登录。');
  const source = sources.find(s => s.kind === kind);
  const owner = directory ? buyerId : userId;
  if (!source || !owner || typeof id !== 'string' || !id.length || id.length > 300 ||
      (buyerId && buyerId !== owner)) throw notFound();
  const local = await openSources({ mf, db });
  const store = await local.store(source);
  const base = await store.query(source);
  if (!base) throw notFound();
  const rows = await store.read(`SELECT * FROM (${base}) WHERE ownerId=? AND sortKey=? LIMIT 2`, [owner, id]);
  if (rows.length !== 1) throw notFound();
  const row = rows[0];
  return {
    record: recordFor(source, row, local, directory),
    updatedAt: iso(row.updatedMs),
    ...await source.details(row, store),
  };
}

// Reuse the order projections. Only a stable settlement key and receipt metadata cross
// this boundary. Local wallet captures also cover future products without a history view.
export async function readSales({ db, mf, since, launch, onSale }) {
  const local = await openSources({ db, mf });
  const result = await Promise.allSettled(sources.map(async source => {
    const store = await local.store(source);
    const base = await store.query(source);
    if (!base) return;
    const changed = base.includes(' AS updatedMs') ? ' OR updatedMs>=?' : '';
    const rows = await store.read(`SELECT * FROM (${base}) WHERE ownerId IS NOT NULL AND createdMs>=?
      AND (createdMs>=?${changed}) ORDER BY createdMs`, changed ? [launch,since,since] : [launch,since]);
    for (const row of rows) {
      const item = recordFor(source, row, local);
      if (!item.createdAt || !item.id) continue;
      let reference;
      switch (source.kind) {
        case 'esim_purchase':
          if (!['allocating','ready'].includes(item.status)) continue;
          reference = row.sortKey;
          break;
        case 'esim_renewal':
          if (item.status !== 'succeeded') continue;
          reference = row.sortKey;
          break;
        case 'digital_order':
          if (item.status !== 'delivered' && !(item.status === 'processing' && item.amountRaw != null)) continue;
          reference = 'tgx:' + row.localId;
          break;
        case 'warehouse_claim':
          if (row.stockOrder && local.stockCharge && item.amountRaw === null) continue;
          reference = row.stockOrder || 'claim:' + row.sortKey;
          break;
        case 'address_order':
          if (['failed','cancelled','refunded'].includes(item.status)) continue;
          if (item.amountRaw == null && !['payment_confirmed','delivered','complete'].includes(item.status)) continue;
          reference = local.addressCharge && db.prepare(
            'SELECT id FROM address_bills WHERE request_no=? AND user_id=?').get(row.sortKey, row.ownerId)?.id;
          reference ||= 'request:' + row.sortKey;
          break;
        case 'template_download':
          reference = db.prepare('SELECT reference FROM wallet_entries WHERE rowid=? AND user_id=?')
            .get(Number(row.sortKey.slice(9)),row.ownerId)?.reference?.slice(6);
          break;
        case 'gg_line':
          if (item.status !== 'delivered') continue;
          reference = 'gg:' + row.sortKey;
          break;
        default: continue;
      }
      if (reference) onSale({ ...item, reference, userId: row.ownerId, email: maskedEmail(row.account) });
    }
  }));
  // A debit committed just before its order is enriched must not cause two messages.
  // Use the same user/reference pair as the corresponding order and avoid exposing
  // internal references (including private download receipts) in the fallback.
  for (const row of db.prepare(`SELECT rowid AS seq, user_id, reference, -delta AS amount, created_at
    FROM wallet_entries WHERE reference LIKE 'spend:%' AND delta < 0 AND created_at >= ?`).all(since)) {
    onSale({ userId: row.user_id, reference: row.reference.slice(6), kind: 'spend',
      id: 'W-' + row.seq, quantity: 1, amountRaw: row.amount, createdAt: iso(row.created_at) });
  }
  return result.every(r => r.status === 'fulfilled');
}
