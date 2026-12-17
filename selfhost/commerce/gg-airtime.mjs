import {randomBytes,randomUUID} from 'node:crypto';
import {fault} from './wallet.mjs';
import {canManageAccounts} from '../resource-operations/account-access.mjs';
import {hash,profile} from './gg-profile.mjs';

// Both services share the startup config. There is exactly one getUpdates loop, owned by
// the existing eSIM bot. No bot secrets or callback URLs are exposed by this registry.
const registered = new WeakMap();
export const airtimeFor = config => registered.get(config);
export const ggPrefix='yorke-esim:g:';
const numberValue = v => /^-?\d{1,10}(\.\d{1,8})?$/.test(String(v)) ? Number(v) : null;
const euro = cents => (cents/100).toFixed(2);
const low = line => numberValue(line.balance)!==null && Number(line.balance)<=0;
const resultState = {
  checking:'核对中',sending:'充值处理中',review:'结果待核对',failed:'未完成',skipped:'已取消',
  credited:'已充值',observed:'已检测到余额增加',resolved:'已人工核对',
};
function centsOf(value) {
  if (typeof value!=='string' || !/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(value)) throw fault(400,'Invalid EUR amount');
  const [units,decimal='']=value.split('.');
  const cents=Number(units)*100+Number(decimal.padEnd(2,'0'));
  if (cents<1) throw fault(400,'Invalid EUR amount');
  return cents;
}
const pattern=/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;

export function createAirtime({config,db,wallet,api,post,now,refresh,getBalance,clearBalance,vault,connected}) {
  db.exec(`CREATE TABLE IF NOT EXISTS gg_line_cache(
      id TEXT PRIMARY KEY, sealed BLOB NOT NULL, signature TEXT NOT NULL, current INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS gg_sync(id INTEGER PRIMARY KEY,at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS gg_listener(id INTEGER PRIMARY KEY,at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS gg_airtime(
      id TEXT PRIMARY KEY, request TEXT UNIQUE NOT NULL, line_id TEXT NOT NULL, user_id TEXT NOT NULL,
      channel TEXT NOT NULL, cents INTEGER NOT NULL, state TEXT NOT NULL, reason TEXT,
      before_eur REAL, after_eur REAL, charged REAL, vat REAL, created INTEGER NOT NULL, updated INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS gg_airtime_recent ON gg_airtime(line_id,created DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS gg_inflight ON gg_airtime(line_id) WHERE state IN ('checking','sending','review');
    CREATE TABLE IF NOT EXISTS gg_empty(
      token TEXT PRIMARY KEY, line_id TEXT NOT NULL, created INTEGER NOT NULL, closed INTEGER, actor TEXT,
      bot_key TEXT, user_id TEXT, message INTEGER, action_id TEXT, notified TEXT, retry INTEGER DEFAULT 0);
    CREATE UNIQUE INDEX IF NOT EXISTS gg_one_empty ON gg_empty(line_id) WHERE closed IS NULL;`);
  const started=now();
  // An interrupted GET never sent money. A POST interrupted before its receipt is
  // never replayed, even if Telegram redelivers the callback.
  if(connected) {
    db.prepare("UPDATE gg_airtime SET state='failed',reason='interrupted_check',updated=? WHERE state='checking'").run(started);
    db.prepare("UPDATE gg_airtime SET state='review',reason='interrupted',updated=? WHERE state='sending'").run(started);
  }
  const byId=db.prepare('SELECT * FROM gg_airtime WHERE id=?');
  const byRequest=db.prepare('SELECT * FROM gg_airtime WHERE request=?');
  const byToken=db.prepare('SELECT * FROM gg_empty WHERE token=?');
  const cached=db.prepare('SELECT * FROM gg_line_cache WHERE id=? AND current=1');
  const lineFor=id=>{
    const row=cached.get(id);
    if(!row) throw fault(404,'Line not found');
    return vault.open(row.sealed,'gg:line:'+row.id);
  };
  const pending=db.prepare("SELECT * FROM gg_airtime WHERE line_id=? AND state IN ('checking','sending','review')");
  const receipt=row=>({id:row.id,state:row.state,reason:row.reason,amount:euro(row.cents),channel:row.channel,
    before:row.before_eur,after:row.after_eur,charged:row.charged,vat:row.vat,created:row.created,updated:row.updated});
  const history=id=>db.prepare('SELECT * FROM gg_airtime WHERE line_id=? ORDER BY created DESC LIMIT 20').all(id).map(receipt);
  function observe(lines,at) {
    if(!vault.ready || !connected || !lines.size) return;
    const existing=new Map(db.prepare('SELECT id,signature,current FROM gg_line_cache').all().map(r=>[r.id,r]));
    const upsert=db.prepare(`INSERT INTO gg_line_cache VALUES(?,?,?,1) ON CONFLICT(id) DO UPDATE
      SET sealed=excluded.sealed, signature=excluded.signature, current=1`);
    const close=db.prepare('UPDATE gg_empty SET closed=? WHERE line_id=? AND closed IS NULL');
    const create=db.prepare('INSERT OR IGNORE INTO gg_empty(token,line_id,created) VALUES(?,?,?)');
    const resolved=db.prepare("UPDATE gg_airtime SET state='observed',after_eur=?,updated=? WHERE id=? AND state='review'");
    wallet.atomic(()=>{
      for(const item of lines.values()){
        const signature=hash(JSON.stringify(item));
        const prior=existing.get(item.id);
        if(!prior?.current || prior.signature!==signature)
          upsert.run(item.id,vault.seal(item,'gg:line:'+item.id),signature);
        if(numberValue(item.balance)===null) continue;
        const active=pending.get(item.id);
        if(active?.state==='review' && active.before_eur!=null && Number(item.balance)+1e-8 >= active.before_eur+active.cents/100)
          resolved.run(Number(item.balance),at,active.id);
        if(low(item)) create.run(randomBytes(16).toString('hex'),item.id,at);
        else close.run(at,item.id);
      }
      for(const [id,row] of existing) if(row.current && !lines.has(id)) {
        db.prepare('UPDATE gg_line_cache SET current=0 WHERE id=?').run(id);
        close.run(at,id);
      }
      db.prepare('INSERT OR REPLACE INTO gg_sync VALUES(1,?)').run(at);
    });
  }
  function offline() {
    const last=db.prepare('SELECT at FROM gg_sync WHERE id=1').get();
    if(!vault.ready || !last) throw fault(503,'Provider unavailable');
    return {at:last.at,stale:true,lines:new Map(db.prepare('SELECT id,sealed FROM gg_line_cache WHERE current=1')
      .all().map(row=>[row.id,vault.open(row.sealed,'gg:line:'+row.id)]))};
  }
  function claim(user,id,cents,request,channel,token=null) {
    return wallet.atomic(()=>{
      if(!connected || !vault.ready || !canManageAccounts(config,user) || user.enabled===false)
        throw fault(403,'Administrator only');
      const old=byRequest.get(request);
      if(old){
        if(old.line_id!==id||old.cents!==cents||old.user_id!==user.id) throw fault(409,'Request mismatch');
        return {row:old,prior:true};
      }
      if(!cached.get(id)) throw fault(404,'Line not found');
      if(pending.get(id)) throw fault(409,'Airtime already in progress');
      if(db.prepare("SELECT 1 FROM gg_airtime WHERE line_id=? AND updated>? AND state IN ('credited','observed')").get(id,now()-60_000))
        throw fault(409,'Recently recharged');
      const ref='GA-'+randomUUID();
      db.prepare(`INSERT INTO gg_airtime(id,request,line_id,user_id,channel,cents,state,created,updated)
        VALUES(?,?,?,?,?,?,'checking',?,?)`).run(ref,request,id,user.id,channel,cents,now(),now());
      if(token && !db.prepare('UPDATE gg_empty SET action_id=? WHERE token=? AND line_id=? AND closed IS NULL AND action_id IS NULL')
        .run(ref,token,id).changes) throw fault(409,'Expired reminder');
      return {row:byId.get(ref)};
    });
  }
  function finish(row,state,reason=null,after=null,charged=null,vat=null) {
    db.prepare(`UPDATE gg_airtime SET state=?,reason=?,after_eur=?,charged=?,vat=?,updated=?
      WHERE id=? AND state IN ('checking','sending')`).run(state,reason,after,charged,vat,now(),row.id);
    return receipt(byId.get(row.id));
  }
  async function statusOf(line) {
    const status=await api('line/status',line.number);
    const value=numberValue(status.balance_precise ?? status.balance);
    if(String(status.msisdn)!==line.number || status.currency!=='EUR' || value==null) throw fault(503,'Balance unavailable');
    return value;
  }
  async function execute(row,stillOwner=()=>true) {
    let line,before;
    try {
      line=lineFor(row.line_id);
      const live=profile((await api('line/get_line',line.number)).line);
      if(live?.id!==line.id || !line.iccid) return finish(row,'skipped','line_changed');
      before=await statusOf(line);
      if(row.channel==='telegram' && before>0) {
        db.prepare('UPDATE gg_empty SET closed=? WHERE action_id=?').run(now(),row.id);
        return finish(row,'skipped','positive',before);
      }
      const funds=await getBalance(true);
      if(!Number.isFinite(funds)) throw Error();
      if(Math.round(funds*100)<row.cents) return finish(row,'failed','wallet',before);
    } catch { return finish(row,'failed','preflight'); }
    if(!stillOwner()) return finish(row,'skipped','unavailable');
    if(row.channel==='telegram' && !db.prepare('SELECT 1 FROM gg_empty WHERE action_id=? AND closed IS NULL').get(row.id))
      return finish(row,'skipped','positive',before);
    const changed=db.prepare("UPDATE gg_airtime SET state='sending',before_eur=?,updated=? WHERE id=? AND state='checking'")
      .run(before,now(),row.id);
    if(!changed.changes) return receipt(byId.get(row.id));
    // No POST retries: this provider does not accept a client idempotency key.
    const result=await post('checkout/recharge',{msisdn:line.number,payment_method:'wallet',
      recharge_amount:euro(row.cents)},line.number).catch(()=>null);
    clearBalance();
    const final=result?.ok && result.body?.success===true;
    const rejected=result?.rejected===true;
    const after=await statusOf(line).catch(()=>null);
    const observed=after!=null && after+1e-8>=before+row.cents/100;
    // A wallet receipt alone does not prove airtime appeared on the selected line.
    const receiptState=observed?(final?'credited':'observed'):rejected?'failed':'review';
    const out=finish(row,receiptState,rejected?'declined':final && !observed?'pending_credit':null,after,
      numberValue(result?.body?.payment_amount),numberValue(result?.body?.vat_amount));
    if(after>0) db.prepare('UPDATE gg_empty SET closed=? WHERE line_id=? AND closed IS NULL').run(now(),row.line_id);
    void refresh().catch(()=>{});
    return out;
  }
  async function recharge(user,body) {
    if(!pattern.test(body.requestId)||typeof body.id!=='string') throw fault(400,'Invalid request');
    const {row,prior}=claim(user,body.id,centsOf(body.amount),'web:'+body.requestId,'web');
    return prior ? receipt(row) : execute(row);
  }

  const activeSession=s=>s && connected && vault.ready && canManageAccounts(config,s.user) && s.user?.enabled!==false &&
    String(config.bindings.TELEGRAM_DIRECT_ACTOR_ID)===s.actor && s.actor===s.chatId;
  const label=line=>'爱沙尼亚 +372 · ••••'+line.number.slice(-4)+(line.info?.nickname?' · '+line.info.nickname.slice(0,50):'');
  let sweeping, nextSend=0, lastBeat=-Infinity;
  const expiry=7*86_400_000;
  const keyOf=alert=>ggPrefix+alert.token;
  function bind(session,query) {
    if(!activeSession(session)||!query || typeof query.data!=='string' || !query.data.startsWith(ggPrefix))return null;
    const token=query.data.slice(ggPrefix.length);
    if(!/^[a-f0-9]{32}$/.test(token) || String(query.from?.id)!==session.actor || query.from.is_bot ||
      query.message?.chat?.type!=='private'||String(query.message.chat.id)!==session.chatId||
      query.message.from?.is_bot!==true||String(query.message.from?.id)!==session.botId||
      !Number.isSafeInteger(query.message.date)||query.message.date<=0) return null;
    const a=byToken.get(token);
    return a && a.message && a.message===query.message.message_id && a.bot_key===session.botKey &&
      a.actor===session.actor && a.user_id===session.user.id ? a : null;
  }
  function click(session,query) {
    const alert=bind(session,query);
    if(!alert) return {text:'此充值按钮无法使用。'};
    if(alert.action_id) return {text:resultState[byId.get(alert.action_id)?.state] || '此操作已处理。'};
    if(alert.closed || alert.created+expiry<now())return {text:'提醒已失效，请核对当前号码余额。'};
    try {
      const {row}=claim(session.user,alert.line_id,100,'tg:'+alert.token,'telegram',alert.token);
      return {text:'正在核对余额并充值 €1，请勿重复点击。',id:row.id,
        run:async authorized=>{await execute(row,authorized);}};
    } catch {return {text:'此号码正在处理或近期已充值，请核对余额。'};}
  }
  async function sweep(session,transport) {
    if(!activeSession(session) || now()<nextSend) return;
    const send=(method,data)=>transport(session.botToken,method,{chat_id:session.chatId,...data});
    const tick=now();
    if(tick-lastBeat>=60_000) {
      db.prepare('INSERT OR REPLACE INTO gg_listener VALUES(1,?)').run(tick);
      lastBeat=tick;
    }
    const outcome=db.prepare(`SELECT a.*,r.state,r.reason,r.after_eur FROM gg_empty a JOIN gg_airtime r ON r.id=a.action_id
      WHERE a.bot_key=? AND a.actor=? AND a.user_id=? AND a.retry<=? AND r.state NOT IN ('checking','sending')
      AND (a.notified IS NULL OR a.notified!=r.state) ORDER BY r.updated LIMIT 1`)
      .get(session.botKey,session.actor,session.user.id,tick);
    if(outcome) {
      const title=resultState[outcome.state];
      const detail={positive:'线路已有余额，未发起充值。',wallet:'上游钱包余额不足。',line_changed:'线路已变更，未充值。',
        preflight:'上游核对失败，未充值。',declined:'上游未受理。',interrupted_check:'预检中断，未发起充值。'}[outcome.reason];
      const message=['Yorke AI · 爱沙尼亚号码续费',title+' · 本次申请 €1',detail,
        outcome.state==='review'?'话费到账尚未确认。请核对上游记录，系统不会重试扣款。':'',
        outcome.after_eur==null?'':'当前话费 €'+outcome.after_eur,outcome.action_id];
      try {message.splice(1,0,label(lineFor(outcome.line_id)));} catch {}
      try {
        const edit={message_id:outcome.message,text:message.filter(Boolean).join('\n'),
          reply_markup:{inline_keyboard:[[{text:title,callback_data:keyOf(outcome)}]]}};
        try { await send('editMessageText',edit); }
        catch (e) {
          if(e?.editGone) await send('sendMessage',{text:edit.text,protect_content:true});
          else if(!e?.notModified) throw e;
        }
        db.prepare('UPDATE gg_empty SET notified=? WHERE token=?').run(outcome.state,outcome.token);
      } catch(e) {db.prepare('UPDATE gg_empty SET retry=? WHERE token=?').run(tick+Math.max(30,e?.retryAfter||0)*1000,outcome.token);}
      nextSend=now()+1200;
      return;
    }
    const syncAt=db.prepare('SELECT at FROM gg_sync WHERE id=1').get()?.at;
    if(!syncAt || tick-syncAt>300_000) return;
    // Renew expired buttons without charging. Old, unbound or forwarded callbacks cannot authorize a debit.
    const alert=db.prepare(`SELECT a.* FROM gg_empty a WHERE a.closed IS NULL AND a.action_id IS NULL
      AND a.retry<=? AND (a.message IS NULL OR a.created<? OR a.bot_key!=? OR a.actor!=? OR a.user_id!=?)
      ORDER BY a.created LIMIT 1`).get(tick,tick-expiry,session.botKey,session.actor,session.user.id);
    if(!alert) return;
    const line=lineFor(alert.line_id);
    if(!low(line) || pending.get(line.id)) {
      db.prepare('UPDATE gg_empty SET retry=? WHERE token=?').run(tick+120_000,alert.token);
      return;
    }
    const token=randomBytes(16).toString('hex');
    db.prepare(`UPDATE gg_empty SET token=?,created=?,actor=?,bot_key=?,user_id=?,message=NULL,retry=?
      WHERE token=? AND closed IS NULL AND action_id IS NULL`)
      .run(token,tick,session.actor,session.botKey,session.user.id,tick+60_000,alert.token);
    const origin=db.prepare('SELECT 1 FROM gg_deliveries WHERE line_id=?').get(line.id)?'已售号码':'自用号码';
    const text=['Yorke AI · 号码话费不足',label(line)+' · '+origin,'当前话费 €'+Number(line.balance),
      '点击下方按钮将从 eSIM.GG 钱包为此号码充值 €1。'].join('\n');
    try {
      const sent=await send('sendMessage',{text,protect_content:true,reply_markup:{inline_keyboard:[
        [{text:'续费 €1',callback_data:ggPrefix+token}]]}});
      if(!Number.isSafeInteger(sent?.message_id) || sent.message_id<=0)throw Error();
      db.prepare('UPDATE gg_empty SET message=?,retry=0 WHERE token=?').run(sent.message_id,token);
    } catch(e) {
      db.prepare('UPDATE gg_empty SET retry=? WHERE token=?').run(tick+Math.max(60,e?.retryAfter||0)*1000,token);
    }
    nextSend=now()+1200;
  }
  const drain=(session,transport)=>sweeping??=sweep(session,transport).finally(()=>{sweeping=null;});
  const botReady=()=>now()-(db.prepare('SELECT at FROM gg_listener WHERE id=1').get()?.at ?? -Infinity)<180_000;
  const service={observe,offline,history,recharge,click,drain,botReady};
  if(connected) registered.set(config,service);
  return service;
}
