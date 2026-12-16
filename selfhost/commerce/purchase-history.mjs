import { fault } from './wallet.mjs';

const pageSize = 25;
const categories = ['all', 'esim', 'warehouse', 'template', 'address', 'digital'];
const epochMs = field => `CAST(round((julianday(${field}) - 2440587.5) * 86400000) AS INTEGER)`;
const amount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const name = (value, fallback) => typeof value === 'string' && value.trim() ? value.trim() : fallback;
const stockDelivery = row => {
  if (row.undelivered) return 'delivery_failed';
  if (row.unconfirmed) return 'delivery_uncertain';
  return row.delivered === row.quantity ? 'delivered' : 'claimed';
};

function presentPurchase(row) {
  let items = [];
  try {
    const parsed = JSON.parse(row.lines);
    if (Array.isArray(parsed)) items = parsed.filter(item => item && typeof item === 'object');
  } catch {}
  const names = [...new Set(items.map(item => name(item.name, '')).filter(Boolean))];
  const quantity = items.reduce((sum, item) =>
    sum + (Number.isSafeInteger(item.count) && item.count > 0 ? item.count : 0), 0);
  return {
    id: row.sortKey,
    name: name(names.join('、'), 'eSIM 套餐'),
    quantity: Number.isSafeInteger(quantity) && quantity > 0 ? quantity : 1,
    amountRaw: ['allocating', 'ready'].includes(row.status) ? amount(row.amount) : null,
    status: ['preparing', 'submitting'].includes(row.status) ? 'uncertain' : row.status,
  };
}

function readCursor(category, cursor) {
  if (!cursor) return null;
  try {
    if (!/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) throw Error();
    const [filter, time, rank, key] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (filter !== category || !Number.isSafeInteger(time) || !Number.isFinite(new Date(time).getTime()) ||
        !Number.isInteger(rank) || !sources[rank] || (category !== 'all' && sources[rank].category !== category) ||
        typeof key !== 'string' || !key.length || key.length > 200) throw Error();
    return { time, rank, key };
  } catch {
    throw fault(400, '购买记录分页无效，请重新加载。');
  }
}

function queryPage(sql, userId, rank, cursor) {
  let boundary = '';
  const args = [userId];
  if (cursor) {
    if (rank === cursor.rank) {
      boundary = 'AND (createdMs < ? OR (createdMs = ? AND sortKey COLLATE BINARY < ?))';
      args.push(cursor.time, cursor.time, cursor.key);
    } else {
      boundary = rank < cursor.rank ? 'AND createdMs <= ?' : 'AND createdMs < ?';
      args.push(cursor.time);
    }
  }
  return {
    sql: `SELECT * FROM (${sql}) WHERE createdMs IS NOT NULL ${boundary}
      ORDER BY createdMs DESC, sortKey COLLATE BINARY DESC LIMIT ?`,
    args: [...args, pageSize + 1],
  };
}

function warehouseQuery(tables) {
  const mapped = tables.has('warehouse_allocation_items');
  // New stock orders group the issued items. Earlier claims do not have an allocation row.
  const order = mapped ? 'a.order_id' : 'NULL';
  const key = `CASE WHEN ${order} IS NULL THEN 'claim:' || i.id ELSE 'order:' || substr(${order}, -36) END`;
  return `SELECT ${key} AS sortKey, ${order} AS stockOrder, MIN(i.product_name) AS name,
    MAX(${epochMs('i.claimed_at')}) AS createdMs, COUNT(*) AS quantity,
    SUM(CASE WHEN i.email_status IN ('accepted','sent','delivered') THEN 1 ELSE 0 END) AS delivered,
    SUM(CASE WHEN i.email_status='failed' THEN 1 ELSE 0 END) AS undelivered,
    SUM(CASE WHEN i.email_status IN ('unknown','sending') THEN 1 ELSE 0 END) AS unconfirmed
    FROM warehouse_inventory i
    ${mapped ? 'LEFT JOIN warehouse_allocation_items a ON a.id=i.id' : ''}
    WHERE i.claimed_by_user_id=? AND i.status='claimed'
    GROUP BY sortKey, stockOrder`;
}

const digitalStatus = new Map([
  ['delivered', 'delivered'], ['fulfilled', 'delivered'], ['completed', 'delivered'], ['ready', 'delivered'],
  ['pending', 'processing'], ['paid', 'processing'], ['ordered', 'processing'], ['processing', 'processing'],
  ['failed', 'failed'], ['rejected', 'failed'], ['refunded', 'refunded'],
  ['cancelled', 'cancelled'], ['canceled', 'cancelled'],
]);

const sources = [
  {
    category: 'esim', kind: 'esim_purchase', table: 'esim_purchase_orders',
    query: `SELECT id AS sortKey, status, amount, lines, ${epochMs('created_at')} AS createdMs
      FROM esim_purchase_orders WHERE user_id=?`,
    present: presentPurchase,
  },
  {
    category: 'esim', kind: 'esim_renewal', table: 'esim_renewal_lines',
    query: `SELECT id AS sortKey, plan_name AS name, status, amount, ${epochMs('created_at')} AS createdMs
      FROM esim_renewal_lines WHERE user_id=?`,
    present: row => ({
      id: row.sortKey, name: name(row.name, 'eSIM 续费'), quantity: 1,
      amountRaw: row.status === 'succeeded' ? amount(row.amount) : null, status: row.status,
    }),
  },
  {
    category: 'warehouse', kind: 'warehouse_claim', table: 'warehouse_inventory',
    query: warehouseQuery,
    present: (row, local) => {
      const order = local.stockCharge && row.stockOrder
        ? local.stockCharge.get(row.stockOrder, local.userId) : null;
      return {
        id: row.sortKey.slice(row.sortKey.indexOf(':') + 1),
        name: name(row.name, '库存商品'),
        quantity: row.quantity,
        amountRaw: order?.quantity === row.quantity ? amount(order.unit_raw * order.quantity) : null,
        status: stockDelivery(row),
      };
    },
  },
  {
    category: 'template', kind: 'template_download', table: 'archive_downloads', local: true,
    query: `SELECT printf('%020d', w.rowid) AS sortKey, w.note AS name, d.state AS status,
      -w.delta AS amount, w.created_at AS createdMs
      FROM wallet_entries w JOIN archive_downloads d
      ON w.reference='spend:template-download:' || d.receipt AND d.user_id=w.user_id
      WHERE w.user_id=? AND w.delta<=0`,
    present: row => ({
      id: 'template-' + row.sortKey,
      name: name(row.name.replace(/^模[版板]下载\s*·\s*/, ''), '模板下载'),
      quantity: 1, amountRaw: amount(row.amount), status: row.status,
    }),
  },
  {
    category: 'address', kind: 'address_order', table: 'address_orders',
    query: `SELECT request_no AS sortKey, template_name AS name, status, ${epochMs('created_at')} AS createdMs
      FROM address_orders WHERE user_id=?`,
    present: (row, local) => {
      const charge = local.addressCharge?.get(row.sortKey, local.userId);
      return {
        id: row.sortKey, name: name(row.name, '地址生成订单'), quantity: 1,
        amountRaw: amount(charge?.amount), status: row.status,
      };
    },
  },
  {
    category: 'digital', kind: 'digital_order', table: 'tgx_orders', local: true,
    query: `SELECT COALESCE(NULLIF(request_no, ''), id) AS sortKey, commodity_name AS name,
      quantity, status, CASE WHEN created_at BETWEEN 1 AND 9999999999
        THEN created_at * 1000 ELSE created_at END AS createdMs
      FROM tgx_orders WHERE user_id=?`,
    present: row => ({
      id: row.sortKey, name: name(row.name, '数字商品'),
      quantity: row.quantity, amountRaw: null, status: digitalStatus.get(row.status) ?? 'unknown',
    }),
  },
];

const tableNames = "SELECT name FROM sqlite_master WHERE type='table'";
const tableSet = rows => new Set(rows.map(row => row.name));
const listOrder = (a, b) => b.time - a.time || b.rank - a.rank || Buffer.compare(Buffer.from(b.key), Buffer.from(a.key));

export async function listPurchaseHistory({ mf, db, userId, category = 'all', cursor }) {
  if (!userId) throw fault(401, '请先登录。');
  if (!categories.includes(category)) throw fault(400, '购买记录分类无效。');
  const boundary = readCursor(category, cursor);
  const selected = sources.map((source, rank) => ({ ...source, rank })).filter(source =>
    category === 'all' || category === source.category);
  let remote;
  function remoteSource() {
    return remote ??= (async () => {
      const database = await mf.getD1Database('DB');
      const { results } = await database.prepare(tableNames).all();
      return { database, tables: tableSet(results) };
    })();
  }

  const localTables = tableSet(db.prepare(tableNames).all());
  const local = {
    userId,
    stockCharge: localTables.has('stock_orders')
      ? db.prepare("SELECT unit_raw, quantity FROM stock_orders WHERE id=? AND user_id=? AND state='fulfilled'")
      : null,
    addressCharge: localTables.has('address_bills') && localTables.has('wallet_entries')
      ? db.prepare(`SELECT -w.delta AS amount FROM address_bills b JOIN wallet_entries w
        ON w.reference='spend:' || b.id AND w.user_id=b.user_id
        WHERE b.request_no=? AND b.user_id=? AND b.state='spent' AND w.delta<=0`)
      : null,
  };

  const results = await Promise.allSettled(selected.map(async source => {
    const { database, tables } = source.local ? { database: db, tables: localTables } : await remoteSource();
    if (!tables.has(source.table) || (source.kind === 'template_download' && !tables.has('wallet_entries'))) return [];
    const base = typeof source.query === 'function' ? source.query(tables) : source.query;
    const page = queryPage(base, userId, source.rank, boundary);
    const statement = database.prepare(page.sql);
    const rows = source.local ? statement.all(...page.args) : (await statement.bind(...page.args).all()).results;
    return rows.map(row => ({
      time: row.createdMs, key: row.sortKey, rank: source.rank,
      record: {
        ...source.present(row, local), category: source.category, kind: source.kind,
        createdAt: new Date(row.createdMs).toISOString(),
      },
    }));
  }));
  const found = results.flatMap(result => result.status === 'fulfilled' ? result.value : []).sort(listOrder);
  const entries = found.slice(0, pageSize);
  const last = entries.at(-1);
  return {
    records: entries.map(entry => entry.record),
    nextCursor: found.length > pageSize
      ? Buffer.from(JSON.stringify([category, last.time, last.rank, last.key])).toString('base64url')
      : null,
    unavailable: [...new Set(results.flatMap((result, i) =>
      result.status === 'rejected' ? [selected[i].category] : []))],
  };
}
