import { createRates } from './gg-rates.mjs';
import { createAirtime } from './gg-airtime.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fault } from './wallet.mjs';
import { discountedPrice } from './pricing.mjs';
import { canManageAccounts } from '../resource-operations/account-access.mjs';
import { fingerprint, hash, labels, profile, profileVault, ggWorkbook, qrPng } from './gg-profile.mjs';

const retail = 100_000; // 10 U final retail; no eSIMAccess multiplier.
const missing = () => fault(404,'Line not found');
const unavailable = () => fault(503,'Provider unavailable');
const sellable = line => line && line.status === 'active' && !!line.iccid && !!line.lpa && (!line.info?.type || line.info.type==='global');
const parseIds = (ids,limit=250) => {
  if (!Array.isArray(ids) || !ids.length || ids.length>limit ||
      ids.some(id => typeof id !== 'string' || !/^[a-f\d]{64}$/.test(id)) || new Set(ids).size !== ids.length)
    throw fault(400,'Invalid selection');
  return ids;
};

// Provider acquisitions have no local checkout. Preserve the supplier's wall clock
// for assigned_at values without a zone, including when the web server changes zone.
function assignmentTime(value) {
  if (typeof value!=='string') return null;
  const match=/^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(\.\d+)?(Z|[+-]\d\d:\d\d)?$/.exec(value);
  if (!match) return null;
  const [,day,time,fraction='',zone='']=match;
  const wall=day+'T'+time+fraction;
  const ms=Date.parse(wall+'Z');
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0,19)!==wall.slice(0,19)) return null;
  if (!zone) return wall;
  const instant=Date.parse(wall+zone);
  return Number.isFinite(instant) ? new Date(instant).toISOString() : null;
}

const lineIds=new Intl.Collator('en',{numeric:true});
function providerOrder(lines) {
  // Sort a copy so the stock allocation and reconciliation loops keep their order.
  return Array.from(lines,line=>({...line,purchasedAt:assignmentTime(line.info?.assigned_at)}))
    .sort((a,b)=>{
      const x=a.purchasedAt || '', y=b.purchasedAt || '';
      if (x!==y) return x>y ? -1 : 1;
      return lineIds.compare(b.info?.id || '',a.info?.id || '') || a.number.localeCompare(b.number);
    });
}

function readConfig() {
  try {
    const name = join(process.cwd(),'config','esim-gg.json');
    return existsSync(name) ? JSON.parse(readFileSync(name,'utf8').replace(/^\uFEFF/,'')) : {};
  } catch { return {}; }
}

export function createGgStore({ config, db, wallet, admin, settings=readConfig(), request=fetch, now=Date.now }) {
  const rates = createRates({request,now});
  const vault = profileVault(config.bindings);
  const connected = /^eg_u_[a-zA-Z0-9_-]+$/.test(settings.apiKey || '');
  const enabled = connected && vault.ready && settings.resale === true;
  const direct = settings.mode==='new';
  const initial = new Set(direct ? [] : settings.initial || []);
  const reserved = new Set(settings.reserved || []);
  db.exec(`CREATE TABLE IF NOT EXISTS gg_inventory(
    id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('listed','private','sold')),
    changed INTEGER NOT NULL, actor TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS gg_orders(
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, request_id TEXT NOT NULL, quantity INTEGER NOT NULL,
      amount INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE(user_id,request_id));
    CREATE INDEX IF NOT EXISTS gg_owner ON gg_orders(user_id,created_at);
    CREATE TABLE IF NOT EXISTS gg_deliveries(
      line_id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES gg_orders(id),
      number_hash TEXT NOT NULL UNIQUE, iccid_hash TEXT NOT NULL UNIQUE, lpa_hash TEXT NOT NULL UNIQUE,
      sealed BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS gg_delivery_order ON gg_deliveries(order_id)`);
  let snapshot, syncing, failedAt=-Infinity, providerBalance, exporting=0;
  async function api(path,number) {
    if (!connected) throw unavailable();
    try {
      const response = await request('https://api.esim.gg/api/'+path,{
        method:'GET', redirect:'error', signal:AbortSignal.timeout(12000),
        headers:{ Authorization:'Bearer '+settings.apiKey, ...(number && {'X-MSISDN':number}) },
      });
      if (!response.ok) throw Error();
      return await response.json();
    } catch { throw unavailable(); }
  }
  const airtime=createAirtime({config,db,wallet,api,post,now,vault,connected,
    refresh:()=>sync(0),getBalance,clearBalance:()=>{providerBalance=null;}});
  const commit = db.prepare('INSERT OR IGNORE INTO gg_inventory VALUES(?,?,?,?,?)');
  const listing = db.prepare('SELECT * FROM gg_inventory WHERE id=?');
  function pool(snap) {
    const pendingNumbers = new Set(pending.all().map(r=>r.number_hash));
    const taken = new Set(db.prepare('SELECT number_hash,iccid_hash,lpa_hash FROM gg_deliveries')
      .all().flatMap(r=>[r.number_hash,r.iccid_hash,r.lpa_hash]));
    const available = [], unique = new Set();
    const inventory = new Map(db.prepare('SELECT * FROM gg_inventory').all().map(r=>[r.id,r]));
    const states = new Map();
    for (const line of snap.lines.values()) {
      const row = inventory.get(line.id);
      const keys = [hash(line.number),hash(line.iccid),hash(line.lpa)];
      let state = 'private';
      if (row?.state === 'sold' || keys.some(k=>taken.has(k))) state = 'sold';
      else if (pendingNumbers.has(keys[0]) || !sellable(line) || keys.some(k=>unique.has(k))) state = 'blocked';
      else if (!direct && !reserved.has(fingerprint(line)) && row?.state === 'listed' && row.fingerprint === fingerprint(line)) {
        state = 'listed';
        available.push(line);
        for (const k of keys) unique.add(k);
      }
      states.set(line.id,state);
    }
    return { available,states };
  }
  async function refresh() {
    const data = await api('line/all');
    if (!Array.isArray(data?.lines)) throw unavailable();
    const lines = new Map();
    for (const item of data.lines) {
      const line = profile(item);
      if (!line) continue;
      if (lines.has(line.id)) throw unavailable();
      lines.set(line.id,line);
    }
    if (!lines.size && (initial.size || reserved.size || data.lines.length || snapshot?.lines.size)) throw unavailable();
    wallet.atomic(() => {
      for (const line of lines.values()) {
        if (initial.has(fingerprint(line)) && sellable(line))
          commit.run(line.id,fingerprint(line),'listed',now(),'initial');
      }
    });
    const at=now();
    airtime.observe(lines,at);
    snapshot = { at, lines, numbers: data.lines.map(l=>hash(String(l?.number || l?.msisdn))) };
    return snapshot;
  }
  async function sync(maxAge=60_000) {
    if (snapshot && now()-snapshot.at < maxAge) return snapshot;
    if (now()-failedAt<10_000) throw unavailable();
    return syncing ??= refresh().catch(e=>{ failedAt=now(); throw e; }).finally(()=>{ syncing=null; });
  }
  async function getBalance(force) {
    if (!force && providerBalance && now()-providerBalance.at<60_000) return providerBalance.balance;
    const data = await api('wallet/balance?currency=eur');
    if (data.currency !== 'EUR' || !Number.isFinite(data.balance)) return null;
    providerBalance = { balance:data.balance,at:now() };
    return data.balance;
  }
  const price = user => discountedPrice(retail,user);
  const summary = line => {
    const {id,number,iccid,balance,lastUsage,validUntil,status,order,purchasedAt}=line;
    return {id,number,iccid,balance,lastUsage,validUntil,status,order,purchasedAt,nickname:line.info?.nickname || null};
  };
  const owned = db.prepare(`SELECT d.*,o.user_id,o.created_at FROM gg_deliveries d JOIN gg_orders o ON d.order_id=o.id
    WHERE o.user_id=? AND (? IS NULL OR o.id=?) ORDER BY o.created_at DESC,o.rowid DESC,d.rowid`);
  function delivered(row) {
    const item = vault.open(row.sealed,JSON.stringify([row.user_id,row.order_id,row.line_id]));
    return { ...item,order:row.order_id,purchasedAt:row.created_at };
  }
  function forUser(user,order) {
    return owned.all(user.id,order,order).map(delivered);
  }
  async function choose(user,ids) {
    if (admin(user)) {
      const snap = await sync().catch(()=>airtime.offline());
      return ids.map(id=>{
        const row = db.prepare('SELECT order_id FROM gg_deliveries WHERE line_id=?').get(id);
        const item = snap.lines.get(id);
        if (item) return { ...item,order:row?.order_id };
        const backup = db.prepare(`SELECT d.*,o.user_id FROM gg_deliveries d JOIN gg_orders o ON o.id=d.order_id WHERE line_id=?`).get(id);
        if (!backup) throw missing();
        return delivered(backup);
      });
    }
    const wanted=new Set(ids);
    const lines=forUser(user,null).filter(line=>wanted.has(line.id));
    if (lines.length!==ids.length) throw missing();
    return lines;
  }
  const receipt = (user,id) => {
    const items = forUser(user,id);
    if (!items.length) throw missing();
    return { id,items:items.map(summary) };
  };
  function replay(user,body) {
    const old = db.prepare('SELECT * FROM gg_orders WHERE user_id=? AND request_id=?').get(user.id,body.requestId);
    if (!old) return currentOpening(user,body);
    if (old.quantity!==body.quantity || old.amount!==body.quotedRaw) throw fault(409,'Order already processed');
    return receipt(user,old.id);
  }
  // A new line costs the provider wallet real money. Only a new, explicit customer
  // request can call checkout. Reconciliation is read-only, even across restarts.
  const autoOpen = enabled && ['new','after-stock'].includes(settings.mode);
  db.exec(`CREATE TABLE IF NOT EXISTS gg_openings(
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, request_id TEXT NOT NULL,
    amount INTEGER NOT NULL, number_hash TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL,
    UNIQUE(user_id,request_id));
    CREATE UNIQUE INDEX IF NOT EXISTS gg_active ON gg_openings(user_id) WHERE state='pending';
    CREATE UNIQUE INDEX IF NOT EXISTS gg_number ON gg_openings(number_hash) WHERE state!='failed';
    CREATE TABLE IF NOT EXISTS gg_search_log(t INTEGER NOT NULL)`);
  const pending = db.prepare("SELECT * FROM gg_openings WHERE state='pending'");
  const pendingById = db.prepare('SELECT * FROM gg_openings WHERE id=?');
  const priorOpening = db.prepare('SELECT * FROM gg_openings WHERE user_id=? AND request_id=?');
  const delivery = db.prepare('INSERT INTO gg_deliveries VALUES(?,?,?,?,?,?)');
  function canOpen() {
    if (!autoOpen || settings.mode==='new') return autoOpen;
    const sold = new Set(db.prepare("SELECT fingerprint FROM gg_inventory WHERE state='sold'").all().map(r=>r.fingerprint));
    return initial.size>0 && [...initial].every(fp=>sold.has(fp));
  }
  function assign(id,user,requestId,total,lines) {
    db.prepare('INSERT INTO gg_orders VALUES(?,?,?,?,?,?)').run(id,user.id,requestId,lines.length,total,now());
    for (const line of lines) {
      const sold=db.prepare("UPDATE gg_inventory SET state='sold',changed=?,actor=? WHERE id=? AND state='listed' AND fingerprint=?")
        .run(now(),user.id,line.id,fingerprint(line));
      if (!sold.changes) throw fault(409,'Stock changed');
      const sealed=vault.seal(line,JSON.stringify([user.id,id,line.id]));
      delivery.run(line.id,id,hash(line.number),hash(line.iccid),hash(line.lpa),sealed);
    }
    wallet.capture(user.id,'gg:'+id,'爱沙尼亚手机号 · '+id);
  }
  function settleOpenings(snap) {
    const open=pending.all();
    if (!open.length) return;
    const lookup=new Map([...snap.lines.values()].map(item=>[hash(item.number),item]));
    for (const row of open) {
      const line=lookup.get(row.number_hash);
      if (!sellable(line)) continue;
      wallet.atomic(()=>{
        if (pendingById.get(row.id).state!=='pending') return;
        commit.run(line.id,fingerprint(line),'listed',now(),'new');
        assign(row.id,{id:row.user_id},row.request_id,row.amount,[line]);
        db.prepare("UPDATE gg_openings SET state='delivered' WHERE id=?").run(row.id);
      });
    }
  }
  async function reconcile() {
    if (!connected) return;
    if (pending.get()) settleOpenings(await sync(0));
    else if (vault.ready) await sync(180_000);
  }
  async function post(endpoint,data,number) {
    const response = await request('https://api.esim.gg/api/'+endpoint,{
      method:'POST', redirect:'error', signal:AbortSignal.timeout(15_000),
      headers:{ Authorization:'Bearer '+settings.apiKey, 'content-type':'application/json',...(number && {'X-MSISDN':number}) },
      body:JSON.stringify(data),
    });
    const body = await response.json();
    return { ok:response.ok, body, rejected:[400,401,403,404,422,429].includes(response.status)
      && !!body?.error && body?.success!==true };
  }
  const currentOpening = (user,body) => {
    const row = priorOpening.get(user.id,body.requestId);
    if (!row) return null;
    if (row.amount!==body.quotedRaw || body.quantity!==1) throw fault(409,'Order already processed');
    if (row.state==='failed') throw fault(422,'Provider declined');
    if (row.state==='delivered') return receipt(user,row.id);
    return {id:row.id,pending:true};
  };
  let opening=false;
  async function provision(user,body,snap,total) {
    if (body.fulfilment!=='new' || body.quantity!==1 || !canOpen()) throw fault(409,'Stock changed');
    if (opening) throw fault(429,'Please retry shortly');
    opening=true;
    try {
      db.prepare('DELETE FROM gg_search_log WHERE t<=?').run(now()-60_000);
      if (db.prepare('SELECT count(*) n FROM gg_search_log').get().n >= 9) throw fault(429,'Please retry shortly');
      db.prepare('INSERT INTO gg_search_log VALUES(?)').run(now());
      const search = await post('number/search',{type:'global',search:'372',zero_price_only:true}).catch(()=>null);
      if (!search?.ok || search.body?.success!==true || !Array.isArray(search.body.search)) throw unavailable();
      const blocked=new Set([...snap.numbers,...db.prepare('SELECT number_hash FROM gg_deliveries').all().map(r=>r.number_hash),
        ...pending.all().map(r=>r.number_hash)]);
      const found=search.body.search.find(x=>x?.price===0 && /^372\d{7,8}$/.test(String(x.msisdn))
        && !blocked.has(hash(String(x.msisdn))));
      if (!found) throw fault(409,'No standard number');
      const number=String(found.msisdn), id='GG-'+randomUUID();
      const old=wallet.atomic(()=>{
        const prior=replay(user,body);
        if (prior) return prior;
        if (!canOpen() || pool(snapshot).available.length) throw fault(409,'Stock changed');
        wallet.reserve(user.id,'gg:'+id,total);
        db.prepare("INSERT INTO gg_openings VALUES(?,?,?,?,?,'pending',?)")
          .run(id,user.id,body.requestId,total,hash(number),now());
      });
      if (old) return old;
      const result=await post('checkout/new_line',{msisdn:number,payment_method:'wallet',recharge_amount:'1.00'}).catch(()=>null);
      providerBalance=null;
      if (result?.rejected && pendingById.get(id).state==='pending') {
        wallet.atomic(()=>{
          wallet.release(user.id,'gg:'+id);
          db.prepare("UPDATE gg_openings SET state='failed' WHERE id=?").run(id);
        });
      } else {
        // Even a positive payment response is insufficient until /line/all confirms
        // the selected number and we have an installable profile.
        await reconcile().catch(()=>{});
      }
      return currentOpening(user,body);
    } finally { opening=false; }
  }
  async function buy(user,body) {
    if (!/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(body.requestId) ||
        !Number.isInteger(body.quantity) || body.quantity<1 || body.quantity>25) throw fault(400,'Invalid order');
    const prior=replay(user,body);
    if (prior) return prior;
    if (!enabled) throw fault(403,'Sales unavailable');
    if (db.prepare("SELECT id FROM gg_openings WHERE user_id=? AND state='pending'").get(user.id))
      throw fault(409,'Pending activation');
    const total = price(user)*body.quantity;
    if (body.quotedRaw !== total) throw fault(409,'Price changed');
    if (wallet.balance(user.id)<total) throw fault(402,'Insufficient balance');
    const snap = await sync(0);
    const priorAfterSync=replay(user,body);
    if (priorAfterSync) return priorAfterSync;
    if (!pool(snap).available.length) return provision(user,body,snap,total);
    if (body.fulfilment!=='stock') throw fault(409,'Stock changed');
    return wallet.atomic(()=>{
      const lines = pool(snap).available.slice(0,body.quantity);
      if (lines.length!==body.quantity) throw fault(409,'Stock changed');
      const id='GG-'+randomUUID();
      wallet.reserve(user.id,'gg:'+id,total);
      assign(id,user,body.requestId,total,lines);
      return receipt(user,id);
    });
  }
  async function handle(user,action,method,fields) {
    if (method==='GET' && action==='rates') return rates.get();
    if (method==='GET' && action==='map') return rates.map();
    const owner=canManageAccounts(config,user);
    if (method==='GET' && ['stock','offer','market'].includes(action)) {
      const snap = !direct && connected && (enabled || admin(user)) ? await sync() : null;
      const available = enabled && !direct ? pool(snap).available.length : 0;
      const result = {connected,enabled,direct,available,onDemand:available===0 && canOpen(),unitRaw:price(user)};
      if (action!=='stock') Object.assign(result, {
        isAdmin:admin(user),manager:owner,
        pending:db.prepare("SELECT id FROM gg_openings WHERE user_id=? AND state='pending'").get(user.id)?.id,
        balanceRaw:wallet.balance(user.id),
        ...(action==='market' && {mine:forUser(user,null).map(summary)}),
      });
      return result;
    }
    if (method!=='POST') throw fault(405,'Unsupported method');
    const body=await fields(24_576);
    if (action==='inventory') {
      if (!admin(user)) throw fault(403,'Administrator only');
      const force=body.refresh===true;
      const [snap,balance]=await Promise.all([sync(force ? 0 : 60_000).catch(()=>airtime.offline()),getBalance(force).catch(()=>null)]);
      const {states,available}=pool(snap);
      const orderIds=new Map(db.prepare('SELECT line_id,order_id FROM gg_deliveries').all().map(r=>[r.line_id,r.order_id]));
      return {balance,botReady:airtime.botReady(),at:snap.at,stale:!!snap.stale,direct,pending:pending.all().map(row=>({id:row.id,at:row.created_at})),listed:available.length,items:providerOrder(snap.lines.values()).map(line=>({
        ...summary(line),state:states.get(line.id),order:orderIds.get(line.id),reserved:reserved.has(fingerprint(line)),
        lastCountry:line.info?.last_seen_country,firstUse:line.info?.first_use,provider:line.info?.provider,
      }))};
    }
    if (action==='list') {
      if (!owner || !enabled || direct) throw fault(403,'Sales unavailable');
      if (typeof body.listed!=='boolean') throw fault(400,'Invalid selection');
      const ids=parseIds(body.ids);
      const snap=await sync(0);
      return wallet.atomic(()=>{
        const {states}=pool(snap);
        for (const id of ids) {
          const item=snap.lines.get(id);
          if (!item || reserved.has(fingerprint(item)) || !['listed','private'].includes(states.get(id))) throw fault(409,'Stock changed');
          const state=body.listed?'listed':'private';
          if (!listing.get(id)) commit.run(id,fingerprint(item),state,now(),user.id);
          else db.prepare("UPDATE gg_inventory SET fingerprint=?,state=?,changed=?,actor=? WHERE id=? AND state!='sold'")
            .run(fingerprint(item),state,now(),user.id,id);
        }
        return {available:pool(snap).available.length};
      });
    }
    if (action==='airtime') {
      if(!owner) throw fault(403,'Administrator only');
      return airtime.recharge(user,body);
    }
    if (action==='buy') return buy(user,body);
    if (action==='order') {
      if (typeof body.id!=='string' || !/^GG-[a-f0-9-]{36}$/i.test(body.id)) throw missing();
      const order = db.prepare('SELECT user_id FROM gg_orders WHERE id=?').get(body.id);
      if (!order || (order.user_id!==user.id && !admin(user))) throw missing();
      return receipt({id:order.user_id},body.id);
    }
    if (action==='detail') {
      const [item]=await choose(user,parseIds([body.id]));
      let line=item,live=false;
      try {
        const current = profile((await api('line/get_line',item.number)).line);
        // A recycled number or a new installation code requires an administrator review.
        if (current?.id===item.id && (admin(user)||(current.lpa && current.lpa===item.lpa))) {
          line={...current,order:item.order}; live=true;
        }
      } catch { /* Confirmed delivery data remain available when the provider is down. */ }
      const png=qrPng(line.lpa);
      const management=admin(user) ? { labels, history:airtime.history(line.id), canRecharge:owner && !!line.iccid && live } : {};
      if (!admin(user)) { const {info,...safe}=line; line=safe; }
      return {line,live,...management,qr:png ? 'data:image/png;base64,'+png.toString('base64') : null};
    }
    if (action==='export') {
      if (exporting>=2) throw fault(429,'Export busy');
      exporting++;
      try {
        const items=await choose(user,parseIds(body.ids));
        const workbook=await ggWorkbook(admin(user) ? providerOrder(items) : items.map(({info,...safe})=>safe));
        return workbook.buffer;
      } finally { exporting--; }
    }
    throw missing();
  }
  return {handle,enabled,reconcile};
}
