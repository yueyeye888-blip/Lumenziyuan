import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { readSales } from './purchase-history.mjs';

const labels = {
  esim_purchase: 'eSIM 流量', esim_renewal: 'eSIM 续订', gg_line: '爱沙尼亚手机号',
  digital_order: '数字商品', template_download: '模版下载', address_order: '地址生成订单',
  warehouse_claim: '库存商品', spend: '商品消费',
};
const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Singapore', dateStyle:'short', timeStyle:'medium' });
const clean = (value, limit) => String(value || '').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,limit);
const digest = value => createHash('sha256').update(value).digest('hex');

function format(sale, email) {
  const buyer = sale.email || (email && /^(.).*@([^@\s]+)$/.test(email) ?
    email.replace(/^(.).*@([^@\s]+)$/, '$1•••@$2') : '#' + digest(sale.userId).slice(0,8));
  const price = sale.amountRaw == null ? '' : '金额  ' + Number((sale.amountRaw / 10000).toFixed(4)) + ' U';
  return ['Yorke AI · 新购买', labels[sale.kind] + '  × ' + (sale.quantity || 1),
    sale.name && clean(sale.name,150), price, '账号  ' + clean(buyer,100), '订单  ' + clean(sale.id,100),
    date.format(new Date(sale.createdAt)) + ' (UTC+8)'].filter(Boolean).join('\n');
}

export function createSaleNotices({ db, mf, identities, config, request = fetch, now = Date.now, sleep = delay }) {
  const settings = config.bindings || {};
  const chat = String(settings.TELEGRAM_ESIM_CHAT_ID || '');
  const token = settings.TELEGRAM_ESIM_BOT_TOKEN;
  const enabled = !!token && /^[1-9]\d*$/.test(chat) && chat === String(settings.TELEGRAM_DIRECT_ACTOR_ID);
  db.exec(`CREATE TABLE IF NOT EXISTS sale_notice_clock(id INTEGER PRIMARY KEY, launch INTEGER, observed INTEGER);
    CREATE TABLE IF NOT EXISTS sale_notice_queue(
      key TEXT PRIMARY KEY, message TEXT, attempts INTEGER DEFAULT 0, due INTEGER, sent INTEGER);
    CREATE INDEX IF NOT EXISTS sale_notice_due ON sale_notice_queue(due) WHERE sent IS NULL`);
  const start = now();
  db.prepare('INSERT OR IGNORE INTO sale_notice_clock VALUES(1,?,?)').run(start,start);
  const seen = db.prepare('SELECT 1 FROM sale_notice_queue WHERE key=?');
  const queue = db.prepare('INSERT OR IGNORE INTO sale_notice_queue(key,message,due) VALUES(?,?,?)');
  let flushing, timer, nextSend = 0;
  async function run() {
    const { launch, observed } = db.prepare('SELECT * FROM sale_notice_clock WHERE id=1').get();
    const scan = now();
    let directory;
    const complete = await readSales({
      db, mf, launch, since: Math.max(launch,observed - 300_000),
      onSale(sale) {
        const key = digest(JSON.stringify([sale.userId,sale.reference]));
        if (seen.get(key)) return;
        if (!sale.email && !directory) directory = new Map((identities?.list?.() || []).map(u=>[u.id,u.email]));
        queue.run(key,format(sale,directory?.get(sale.userId)),now());
      },
    });
    if (complete) db.prepare('UPDATE sale_notice_clock SET observed=? WHERE id=1').run(scan);
    else console.warn('Purchase notification source unavailable. Will reconcile again.');
    if (!enabled || nextSend > now() + 1100) return;
    for (const row of db.prepare('SELECT * FROM sale_notice_queue WHERE sent IS NULL AND due<=? ORDER BY due,rowid LIMIT 16').all(now())) {
      if (nextSend > now()) await sleep(nextSend-now());
      const claim = db.prepare('UPDATE sale_notice_queue SET due=?,attempts=attempts+1 WHERE key=? AND due<=? AND sent IS NULL')
        .run(now()+60_000,row.key,now());
      if (!claim.changes) continue;
      let sent = false, retry = 0;
      try {
        const response = await request(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: chat, text: row.message, protect_content: true,
            link_preview_options: { is_disabled: true } }),
        });
        const body = await response.json();
        sent = response.ok && body.ok === true;
        retry = Number(body.parameters?.retry_after) || 0;
      } catch { /* Transport errors may contain the token URL. Never log them. */ }
      nextSend = now()+1050;
      if (sent) {
        db.prepare('UPDATE sale_notice_queue SET sent=?,message=NULL WHERE key=?').run(now(),row.key);
      } else {
        const wait = Math.max(retry,Math.min(3600, 30 * 2 ** Math.min(7,row.attempts)));
        db.prepare('UPDATE sale_notice_queue SET due=? WHERE key=?').run(now()+wait*1000,row.key);
        if (retry) {
          nextSend = now()+retry*1000;
          db.prepare('UPDATE sale_notice_queue SET due=max(due,?) WHERE sent IS NULL').run(now()+retry*1000);
          break;
        }
      }
    }
  }
  const flush = () => flushing ??= run().finally(() => { flushing = null; });
  function schedule() {
    if (!timer) timer = setTimeout(() => {
      timer = null;
      void flush().catch(() => console.warn('Purchase notification deferred'));
    },1200).unref();
  }
  return { enabled, flush, schedule };
}
