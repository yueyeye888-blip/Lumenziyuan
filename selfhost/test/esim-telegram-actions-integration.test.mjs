import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createTelegramDirectActions } from '../resource-operations/esim-telegram-actions.mjs';
import { telegramReminderPayload } from '../resource-operations/resource-operations.mjs';

const day=86400000;
const shared={botToken:'100:shared',chatId:'55'};
const dedicated='200:dedicated';
const baseUser={id:'owner',email:'owner@example.test',enabled:true};
const batchId='LR-12345678-1234-4123-8123-123456789abc';

function fixture(t, overrides={}, seed) {
  const root=mkdtempSync(join(tmpdir(),'esim-telegram-actions-'));
  mkdirSync(join(root,'data'));
  const config={origin:'https://example.test',bindings:{TELEGRAM_DIRECT_ACTIONS:'1',TELEGRAM_ESIM_BOT_TOKEN:dedicated,
    TELEGRAM_ESIM_CHAT_ID:'55',TELEGRAM_DIRECT_ACTOR_ID:'55',...overrides}};
  let clock=Date.parse('2030-01-01T12:00:00Z');
  let updates=[], owner=baseUser, previewEnabled=true, profile, settlementStatus='succeeded', failNotice=false, throwSubmit=false, failEdit=false;
  const item={esimTranNo:'line-1',packageName:'Three gigabytes',packageCode:'PLAN-1',iccid:'1234567890123456789',expiredTime:new Date(clock+4*day).toISOString()};
  profile=item;
  const calls=[], submitted=[], receipts=new Map(), watches=new Map(), failures=new Map();
  const result=()=>({id:batchId,records:[{batchId,status:settlementStatus,receipt:settlementStatus==='succeeded'?'receipt-example':null,
    amountRaw:12345,expiredTime:new Date(clock+30*day).toISOString(),error:null}]});
  let lastRevision=0;
  const options={root,config,currentAdmin:()=>owner,loadSharedSettings:async()=>shared,now:()=>clock,autoStart:false,markupPause:async()=>{},
    overview:async()=>({status:200,data:{history:{items:[profile]}}}),
    watches:{has:id=>watches.has(id),get:id=>watches.get(id)||null,
      set(ids,watching){const stamp=watching?new Date(lastRevision=Math.max(clock,lastRevision+1)).toISOString():null;
        for(const id of ids) watching?watches.set(id,stamp):watches.delete(id);return stamp;},
      removeIfWatchedAt(id,expected){return watches.get(id)===expected&&watches.delete(id);}},
    purchases:{
      previewReminderRenewal:async(_user,fields)=>{
        assert.equal(fields.resourceId,item.esimTranNo);
        if (!previewEnabled) throw Error('No supported plan');
        return {...fields,expectedPackageCode:'PLAN-1',planCode:'TOPUP_PLAN-1',plan:'Three gigabytes',priceRaw:12345,issuedAt:clock};
      },
      telegramRenewalId:()=>batchId,
      renewFromTelegram:async (user,fields)=>{
        submitted.push({user,fields});
        receipts.set(batchId,true);
        if (throwSubmit) throw Error('Ambiguous transport');
        return result();
      },
      telegramRenewalHistory:async(_user,id)=>{
        if (!receipts.has(id)) { const e=Error('not found');e.status=404;throw e; }
        return result();
      }
    },
    transport:async(token,method,data)=>{
      assert.equal(token,dedicated,'the shared bot must never be polled');
      calls.push({method,data});
      if (failures.get(method)?.length) throw failures.get(method).shift();
      if (method==='getMe') return {id:200,is_bot:true};
      if (method==='getChat') return {id:55,type:'private'};
      if (method==='getWebhookInfo') return {url:''};
      if (method==='getUpdates') { const batch=updates;updates=[];return batch; }
      if (method==='sendMessage'&&failNotice) { failNotice=false;throw Error('Transient notice failure'); }
      if (method==='editMessageReplyMarkup'&&failEdit&&data.reply_markup.inline_keyboard.flat().some(button=>button.text.includes(failEdit))) {
        failEdit=false;throw Error('Transient edit failure');
      }
      return true;
    },
  };
  if (seed) seed({root,item,clock,watches});
  let actions=createTelegramDirectActions(options);
  t.after(async()=>{await actions.close();rmSync(root,{recursive:true,force:true});});
  const settle=async()=>{for(let i=0;i<10;i++) await new Promise(resolve=>setImmediate(resolve));};
  let nextUpdate=1;
  async function issue(messageId=10) {
    const session=actions.sessionFor(shared,baseUser);
    assert.ok(session);
    const row={kind:'expiry',resource:item.esimTranNo,text:'Example reminder'};
    const payload=telegramReminderPayload('55',config.origin,[row]);
    const token=await actions.prepare(session,baseUser,row,item,payload);
    assert.ok(token);
    actions.bind(token,{message_id:messageId});
    return payload;
  }
  function query(data,messageId=10,changes={}) {
    const update_id=nextUpdate++;
    return {update_id,callback_query:{id:`cb-${update_id}`,data,from:{id:55,is_bot:false},
      message:{message_id:messageId,date:100,chat:{id:55,type:'private'},from:{id:200,is_bot:true}},...changes}};
  }
  return {
    get actions(){return actions;}, config, item, calls, submitted, watches, options,issue,query,settle,root,
    async step(batch=[]) {updates=batch;await actions.runOnce?.();await settle();},
    advance:ms=>clock+=ms, now:()=>clock, state:status=>settlementStatus=status,
    failTransport:(method,error)=>failures.set(method,[...(failures.get(method)||[]),error]),
    pollRequests:()=>calls.filter(call=>call.method==='getUpdates').map(call=>call.data),
    failNotice:()=>failNotice=true, failEdit:(status)=>failEdit=status, throwSubmit:()=>throwSubmit=true,
    disablePreview:()=>previewEnabled=false, setProfile:value=>profile=value,
    disableOwner:()=>owner={...baseUser,enabled:false},
    async restart(){await actions.close();actions=createTelegramDirectActions(options);},
    notices:()=>calls.filter(call=>call.method==='sendMessage').map(call=>call.data.text),
    markup:(messageId)=>calls.filter(call=>call.method==='editMessageReplyMarkup'&&call.data.message_id===messageId).at(-1)?.data.reply_markup.inline_keyboard.flat(),
    persisted:messageId=>{
      const db=new DatabaseSync(join(root,'data','site-esim-telegram-actions.sqlite'),{readOnly:true});
      try {return db.prepare('SELECT * FROM esim_telegram_actions WHERE message_id=?').get(messageId);}finally{db.close();}
    },
  };
}

test('one-click callbacks bind one original quote to one provider renewal across both expiry notices',async t=>{
  const f=fixture(t);
  // The new private bot may already have the owner's /start queued before callback filtering is set.
  await f.step([{update_id:900,message:{text:'/start',chat:{id:55,type:'private'},from:{id:55,is_bot:false}}}]);
  assert.equal(f.actions.status.ready,true);
  const first=await f.issue(10),lastDay=await f.issue(11);
  const renew=first.reply_markup.inline_keyboard[0][0];
  const watch=first.reply_markup.inline_keyboard[1][0];
  assert.equal(renew.text,'续订');
  assert.ok(renew.callback_data.length<=64);
  assert.match(first.text,/US\$ 1\.2345/);
  assert.equal(renew.url,undefined);
  assert.ok(f.calls.some(call=>call.method==='getUpdates'&&call.data.allowed_updates.includes('callback_query')));
  await f.step([f.query(renew.callback_data,10,{from:{id:999,is_bot:false}}),
    f.query(renew.callback_data,11), f.query(renew.callback_data,10,{message:{message_id:10,date:100,chat:{id:55,type:'group'},from:{id:200}}})]);
  assert.equal(f.submitted.length,0,'reject unrelated actors and messages');
  await f.step([f.query(renew.callback_data),f.query(renew.callback_data),f.query(watch.callback_data),
    f.query(lastDay.reply_markup.inline_keyboard[0][0].callback_data,11)]);
  assert.equal(f.submitted.length,1);
  const {fields}=f.submitted[0];
  assert.equal(fields.resourceId,f.item.esimTranNo);
  assert.equal(fields.expectedExpiry,f.item.expiredTime);
  assert.equal(fields.expectedPackageCode,'PLAN-1');
  assert.equal(fields.expectedPlanCode,'TOPUP_PLAN-1');
  assert.equal(fields.maxPriceRaw,12345);
  assert.equal(f.watches.size,0);
  assert.equal(f.notices().length,1);
  assert.match(f.notices()[0],/续订成功/);
  assert.match(f.notices()[0],/供应商回执：receipt-example/);
  assert.match(f.notices()[0],/新到期时间：/);
  assert.match(f.notices()[0],/金额：US\$ 1\.2345/);
  assert.deepEqual(f.markup(10).map(button=>button.text),['✅ 已续订']);
  assert.deepEqual(f.markup(11).map(button=>button.text),['✅ 已续订']);
  await f.step([f.query(f.markup(10)[0].callback_data)]);
  assert.equal(f.submitted.length,1,'status button cannot renew');
  await f.restart();
  await f.step([f.query(lastDay.reply_markup.inline_keyboard[0][0].callback_data,11)]);
  assert.equal(f.submitted.length,1,'persisted selection prevents duplicate charge after restart');
});

test('uncertain receipt and failed notification are reconciled without resubmitting',async t=>{
  const f=fixture(t);
  await f.step();
  const message=await f.issue();
  const data=message.reply_markup.inline_keyboard[0][0].callback_data;
  f.state('uncertain');f.throwSubmit();f.failNotice();
  await f.step([f.query(data)]);
  assert.equal(f.submitted.length,1);
  assert.ok(f.notices().some(text=>text.includes('供应商结果待核对')));
  assert.ok(f.notices().every(text=>!text.includes('续订成功')));
  await f.restart();
  f.advance(31_000);
  f.state('succeeded');
  await f.step([f.query(data)]);
  assert.equal(f.submitted.length,1);
  assert.equal(f.notices().filter(text=>text.includes('续订成功')).length,1);
  f.advance(31_000);
  await f.step();
  assert.equal(f.notices().filter(text=>text.includes('续订成功')).length,1);
});

test('unknown price retains web confirmation, observation is local and stale cards cannot be watched',async t=>{
  const f=fixture(t);
  await f.step();
  f.disablePreview();
  const message=await f.issue();
  assert.equal(message.reply_markup.inline_keyboard[0][0].url,'https://example.test/?renewEsim=line-1');
  const watch=message.reply_markup.inline_keyboard[1][0].callback_data;
  assert.ok(watch);
  await f.step([f.query(watch)]);
  assert.equal(f.submitted.length,0);
  assert.ok(f.watches.has(f.item.esimTranNo));
  assert.ok(f.notices().some(text=>text.includes('已加入观察组')));
  await f.step([f.query(watch)]);
  assert.equal(f.notices().length,1);
});

test('watch button verifies original expiry, and disabled administrator cannot authorize it',async t=>{
  const f=fixture(t);
  await f.step();
  const message=await f.issue();
  const watch=message.reply_markup.inline_keyboard[1][0].callback_data;
  f.setProfile({...f.item,expiredTime:new Date(Date.parse(f.item.expiredTime)+day).toISOString()});
  await f.step([f.query(watch)]);
  assert.equal(f.watches.size,0);
  assert.match(f.notices()[0],/资源状态已变化/);
  const other=await f.issue(11);
  f.disableOwner();
  await f.step([f.query(other.reply_markup.inline_keyboard[0][0].callback_data,11)]);
  assert.equal(f.submitted.length,0);
  assert.equal(f.actions.status.ready,false);
});

test('watch can be withdrawn from either reminder, restoring fresh controls and invalidating old callbacks',async t=>{
  const f=fixture(t);
  await f.step();
  const first=await f.issue(10),lastDay=await f.issue(11);
  const oldRenew=first.reply_markup.inline_keyboard[0][0].callback_data;
  const oldWatch=first.reply_markup.inline_keyboard[1][0].callback_data;
  await f.step([f.query(oldWatch)]);
  for (const id of [10,11]) assert.deepEqual(f.markup(id).map(button=>button.text),['👁 已加入观察组','撤回观察组']);
  assert.ok(f.watches.has(f.item.esimTranNo));
  const undo=f.markup(11).find(button=>button.text==='撤回观察组').callback_data;
  await f.step([f.query(undo,10),f.query(undo,11,{from:{id:999,is_bot:false}})]);
  assert.ok(f.watches.has(f.item.esimTranNo));
  await f.step([f.query(undo,11),f.query(undo,11)]);
  assert.equal(f.watches.size,0);
  assert.equal(f.submitted.length,0);
  for (const id of [10,11]) {
    assert.deepEqual(f.markup(id).map(button=>button.text),['↩ 已撤回观察组','续订','不续订并加入观察组']);
    assert.equal(f.persisted(id).button_generation,1);
  }
  await f.restart();
  await f.step([f.query(oldRenew),f.query(oldWatch),f.query(undo,11),f.query(lastDay.reply_markup.inline_keyboard[0][0].callback_data,11)]);
  assert.equal(f.submitted.length,0,'stale buttons must never cause a charge');
  assert.equal(f.watches.size,0);
  const freshRenew=f.markup(10).find(button=>button.text==='续订').callback_data;
  assert.notEqual(freshRenew,oldRenew);
  await f.step([f.query(freshRenew),f.query(freshRenew)]);
  assert.equal(f.submitted.length,1);
  assert.deepEqual(f.markup(10).map(button=>button.text),['✅ 已续订']);
  assert.deepEqual(f.markup(11).map(button=>button.text),['✅ 已续订']);
});

test('withdrawal respects newer observation revisions and never restores expired paid actions',async t=>{
  const f=fixture(t);
  await f.step();
  const original=await f.issue();
  await f.step([f.query(original.reply_markup.inline_keyboard[1][0].callback_data)]);
  const undo=f.markup(10).find(button=>button.text==='撤回观察组').callback_data;
  f.advance(1000);
  const newWatch=f.options.watches.set([f.item.esimTranNo],true);
  await f.step([f.query(undo)]);
  assert.equal(f.options.watches.get(f.item.esimTranNo),newWatch);
  assert.deepEqual(f.markup(10).map(button=>button.text),['👁 观察组状态已更新']);
  f.options.watches.set([f.item.esimTranNo],false);
  await f.step();
  const watchAgain=f.markup(10).find(button=>button.text==='不续订并加入观察组').callback_data;
  await f.step([f.query(watchAgain)]);
  const undoAgain=f.markup(10).find(button=>button.text==='撤回观察组').callback_data;
  f.advance(5*day);
  await f.step([f.query(undoAgain)]);
  assert.equal(f.watches.size,0);
  assert.ok(f.markup(10).every(button=>button.text!=='续订'));
  assert.equal(f.submitted.length,0);
});

test('successful notice and failed inline edit reconcile independently after restart',async t=>{
  const f=fixture(t);
  await f.step();
  const message=await f.issue();
  f.failEdit('已续订');
  await f.step([f.query(message.reply_markup.inline_keyboard[0][0].callback_data)]);
  assert.equal(f.notices().filter(text=>text.includes('续订成功')).length,1);
  assert.equal(f.persisted(10).markup_dirty,1);
  await f.restart();
  f.advance(31_000);
  await f.step();
  assert.equal(f.persisted(10).markup_dirty,0);
  assert.deepEqual(f.markup(10).map(button=>button.text),['✅ 已续订']);
  assert.equal(f.notices().filter(text=>text.includes('续订成功')).length,1);
  assert.equal(f.submitted.length,1);
});

test('legacy terminal receipt is backfilled without altering untouched message or sending another result',async t=>{
  const f=fixture(t,{},({root,item,clock})=>{
    const db=new DatabaseSync(join(root,'data','site-esim-telegram-actions.sqlite'));
    try {
      db.exec(`CREATE TABLE esim_telegram_actions (
        token TEXT PRIMARY KEY, cycle TEXT NOT NULL, bot_key TEXT NOT NULL, actor TEXT NOT NULL,
        user_id TEXT NOT NULL, resource_id TEXT NOT NULL, expires_at TEXT NOT NULL, label TEXT NOT NULL,
        package_code TEXT, plan_code TEXT, price_raw INTEGER, plan TEXT, issued_at INTEGER, batch_id TEXT,
        message_id INTEGER, created_at INTEGER NOT NULL, operation TEXT, phase TEXT,
        notice TEXT, notified INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0)`);
      const insert=db.prepare(`INSERT INTO esim_telegram_actions (token,cycle,bot_key,actor,user_id,resource_id,expires_at,label,message_id,created_at,operation,phase,notice,notified,retry_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      const key=createHash('sha256').update(dedicated).digest('hex');
      insert.run('a'.repeat(24),'confirmed',key,'55',baseUser.id,item.esimTranNo,item.expiredTime,'Three gigabytes',10,clock-12_000,'renew','done',
        'Yorke AI · eSIM 续订结果\n续订成功\n供应商回执：receipt-example',1,clock+18_000);
      insert.run('b'.repeat(24),'unselected',key,'55',baseUser.id,'line-2',item.expiredTime,'Not selected',11,clock-12_000,null,null,null,0,0);
      insert.run('c'.repeat(24),'incomplete',key,'55',baseUser.id,'line-3',item.expiredTime,'续订成功相关套餐',12,clock-12_000,'renew','done',
        '续订未完成\n续订成功相关套餐',1,clock+18_000);
    } finally {db.close();}
  });
  await f.step();
  assert.deepEqual(f.markup(10).map(button=>button.text),['✅ 已续订']);
  assert.equal(f.markup(11),undefined);
  assert.deepEqual(f.markup(12).map(button=>button.text),['⚠️ 续订未完成']);
  assert.equal(f.notices().length,0);
  assert.equal(f.submitted.length,0);
  assert.equal(f.persisted(10).markup_dirty,0);
});

test('missing opt-in and shared token fail closed without polling; unknown update pauses without acknowledgement',async t=>{
  const disabled=fixture(t,{TELEGRAM_DIRECT_ACTIONS:'0'});
  await disabled.step();
  assert.equal(disabled.calls.length,0);
  assert.equal(disabled.actions.status.ready,false);
  const sharedToken=fixture(t,{TELEGRAM_ESIM_BOT_TOKEN:shared.botToken});
  await sharedToken.step();
  assert.equal(sharedToken.calls.length,0);
  assert.equal(sharedToken.actions.status.ready,false);
  const f=fixture(t);
  await f.step([{update_id:1,message:{text:'foreign',chat:{id:80,type:'private'},from:{id:80}}}]);
  assert.equal(f.actions.status.reason,'unexpected_bot_updates');
  assert.equal(f.actions.status.ready,false);
  const before=f.calls.length;
  await f.step();
  assert.equal(f.calls.length,before);
  assert.ok(f.calls.every(call=>!['setWebhook','deleteWebhook'].includes(call.method)));
});

test('Telegram polling diagnoses sanitized failures, honors rate limits and recovers',async t=>{
  const f=fixture(t);
  await f.step();
  const message=await f.issue();
  const secret='12345:private-bot-token and untrusted payload';
  const limited=Object.assign(Error(secret),{status:429,retryAfter:45});
  f.failTransport('getUpdates',limited);
  await f.step();
  assert.equal(f.actions.status.ready,false);
  assert.equal(f.actions.status.reason,'dedicated_bot_unavailable');
  assert.equal(f.actions.status.lastError.stage,'get_updates');
  assert.ok(f.actions.status.lastError.httpStatus===429||f.actions.status.lastError.errorCode===429);
  assert.equal(f.actions.status.consecutiveFailures,1);
  assert.ok(!JSON.stringify(f.actions.status).includes(secret),'do not disclose exception messages or payload');
  assert.ok(f.actions.status.retryAt>=f.now()+45_000,'server-provided rate limit must be respected');
  const retry=f.actions.status.retryAt;
  const before=f.pollRequests().length;
  await f.step();
  assert.equal(f.pollRequests().length,before,'no request during the backoff window');
  f.advance(retry-f.now()+1);
  await f.step();
  assert.equal(f.actions.status.ready,true);
  assert.equal(f.actions.status.consecutiveFailures,0);
  assert.ok(f.actions.status.lastPollAt);
  assert.equal(f.actions.status.lastError.stage,'get_updates','retain last failure for diagnosis after recovery');
  const renew=message.reply_markup.inline_keyboard[0][0].callback_data;
  await f.step([f.query(renew),f.query(renew)]);
  assert.equal(f.submitted.length,1,'callback recovery preserves durable duplicate charge protection');
});

test('repeated transport timeouts fall back to short polls and restore long polling on recovery',async t=>{
  const f=fixture(t);
  await f.step();
  assert.equal(f.pollRequests().at(-1).timeout,10);
  assert.equal(f.actions.status.pollMode,'long');
  for (let n=0;n<2;n++) {
    f.failTransport('getUpdates',new DOMException('contains private data','TimeoutError'));
    await f.step();
    assert.equal(f.actions.status.ready,false);
    assert.equal(f.actions.status.lastError.stage,'get_updates');
    assert.equal(f.actions.status.lastError.category,'timeout');
    assert.equal(f.actions.status.consecutiveFailures,n+1);
    assert.ok(!JSON.stringify(f.actions.status).includes('contains private data'));
    if (Number.isFinite(f.actions.status.retryAt)&&f.actions.status.retryAt>f.now()) f.advance(f.actions.status.retryAt-f.now()+1);
  }
  assert.equal(f.actions.status.pollMode,'short');
  // The fallback must avoid oscillating between long/short polls too quickly.
  f.advance(60_000);
  for (let n=0;n<3;n++) {
    await f.step();
    assert.equal(f.pollRequests().at(-1).timeout,2);
    assert.equal(f.actions.status.ready,true);
    assert.equal(f.actions.status.consecutiveFailures,0);
  }
  assert.equal(f.actions.status.pollMode,'long');
  await f.step();
  assert.equal(f.pollRequests().at(-1).timeout,10);
});

test('private owner messages do not block authorized callbacks; unknown consumer updates still pause',async t=>{
  const f=fixture(t);
  await f.step([
    {update_id:1,message:{text:'普通信息',chat:{id:55,type:'private'},from:{id:55,is_bot:false}}},
    {update_id:2,edited_message:{text:'修改内容',chat:{id:55,type:'private'},from:{id:55,is_bot:false}}}
  ]);
  assert.equal(f.actions.status.ready,true);
  assert.equal(f.submitted.length,0);
  const message=await f.issue();
  await f.step([f.query(message.reply_markup.inline_keyboard[0][0].callback_data)]);
  assert.equal(f.submitted.length,1);
  const oldCount=f.pollRequests().length;
  await f.step([{update_id:1000,message:{text:'foreign',chat:{id:80,type:'private'},from:{id:80}}}]);
  assert.equal(f.actions.status.reason,'unexpected_bot_updates');
  assert.equal(f.actions.status.ready,false);
  await f.step();
  assert.equal(f.pollRequests().length,oldCount+1,'do not consume later updates after foreign update');
});

test('polling consumer conflict is fail closed, not a reason to overwrite or remove a webhook',async t=>{
  const f=fixture(t);
  f.failTransport('getUpdates',Object.assign(Error('sensitive error detail'),{status:409}));
  await f.step();
  assert.equal(f.actions.status.ready,false);
  assert.equal(f.actions.status.reason,'telegram_update_consumer_conflict');
  assert.equal(f.actions.status.lastError.stage,'get_updates');
  assert.ok(f.pollRequests().length===1);
  await f.step();
  assert.ok(f.pollRequests().length===1);
  assert.equal(f.submitted.length,0);
  assert.ok(f.calls.every(call=>!['setWebhook','deleteWebhook'].includes(call.method)));
});

test('startup recovery guard never executes unclaimed callbacks in backlog and accepts a fresh click after empty poll',async t=>{
  const f=fixture(t);
  await f.step();
  const message=await f.issue();
  const renew=message.reply_markup.inline_keyboard[0][0].callback_data;
  const callback=f.query(renew);
  f.config.bindings.TELEGRAM_ESIM_RECOVERY_RECONFIRM='1';
  await f.restart();
  assert.equal(f.actions.status.ready,false);
  await f.step([callback]);
  assert.equal(f.pollRequests().at(-1).timeout,0);
  assert.equal(f.actions.status.ready,false);
  assert.equal(f.actions.status.reconfirming,true);
  assert.equal(f.submitted.length,0);
  assert.equal(f.persisted(10).operation,null);
  assert.ok(f.calls.some(call=>call.method==='answerCallbackQuery'&&call.data.callback_query_id===callback.callback_query.id));
  await f.step();
  assert.equal(f.pollRequests().at(-1).timeout,0);
  assert.equal(f.pollRequests().at(-1).offset,callback.update_id+1);
  assert.equal(f.actions.status.ready,true);
  assert.equal(f.actions.status.reconfirming,false);
  await f.step([f.query(renew),f.query(renew)]);
  assert.equal(f.submitted.length,1);
  assert.equal(f.persisted(10).phase,'done');
});

test('malformed poll replies and network exceptions never expose raw transport details',async t=>{
  const f=fixture(t);
  await f.step();
  const secret='https://api.telegram.org/bot12345:super-secret/getUpdates';
  const error=new TypeError(secret,{cause:Object.assign(new Error('private query payload'),{code:'ECONNRESET'})});
  f.failTransport('getUpdates',error);
  await f.step();
  assert.equal(f.actions.status.ready,false);
  assert.equal(f.actions.status.lastError.stage,'get_updates');
  assert.equal(f.actions.status.lastError.category,'network');
  assert.equal(f.actions.status.lastError.cause,'ECONNRESET');
  assert.ok(!JSON.stringify(f.actions.status).includes(secret));
  assert.ok(!JSON.stringify(f.actions.status).includes('private query payload'));
  if (Number.isFinite(f.actions.status.retryAt)&&f.actions.status.retryAt>f.now()) f.advance(f.actions.status.retryAt-f.now()+1);
  await f.step({invalid:'malformed response containing private content'});
  assert.equal(f.actions.status.ready,false);
  assert.equal(f.actions.status.lastError.stage,'parse_updates');
  assert.equal(f.actions.status.lastError.category,'invalid_response');
  assert.ok(!JSON.stringify(f.actions.status).includes('malformed response containing private content'));
  assert.equal(f.submitted.length,0);
});

test('recovery guard does not consume foreign update batches or resubmit selected actions',async t=>{
  const f=fixture(t);
  await f.step();
  const payload=await f.issue();
  const renew=payload.reply_markup.inline_keyboard[0][0].callback_data;
  await f.step([f.query(renew)]);
  assert.equal(f.submitted.length,1);
  f.config.bindings.TELEGRAM_ESIM_RECOVERY_RECONFIRM='1';
  await f.restart();
  await f.step([f.query(renew),{update_id:900,message:{text:'foreign',chat:{id:80,type:'private'},from:{id:80}}}]);
  assert.equal(f.submitted.length,1);
  assert.equal(f.actions.status.ready,false);
  assert.equal(f.actions.status.reason,'unexpected_bot_updates');
  const before=f.pollRequests().length;
  await f.step();
  assert.equal(f.pollRequests().length,before);
  assert.equal(f.persisted(10).phase,'done');
});

test('recovery guard safely acknowledges the private owner’s stale and inaccessible callback messages',async t=>{
  const f=fixture(t);
  await f.step();
  const reminder=await f.issue();
  const renew=reminder.reply_markup.inline_keyboard[0][0].callback_data;
  f.config.bindings.TELEGRAM_ESIM_RECOVERY_RECONFIRM='1';
  await f.restart();
  const pruned=f.query(`yorke-esim:r:${'f'.repeat(24)}`,99);
  const inaccessible=f.query(renew,10,{message:{message_id:10,date:0,chat:{id:55,type:'private'}}});
  await f.step([pruned,inaccessible]);
  assert.equal(f.actions.status.reason,'reconfirming_backlog');
  assert.equal(f.actions.status.reconfirmedCallbacks,2);
  assert.equal(f.submitted.length,0);
  assert.equal(f.persisted(10).operation,null);
  await f.step();
  assert.equal(f.pollRequests().at(-1).offset,inaccessible.update_id+1);
  assert.equal(f.actions.status.ready,true);
  await f.step([f.query(renew)]);
  assert.equal(f.submitted.length,1);
  // The recovery exception is limited to the pinned private owner.
  await f.restart();
  await f.step([f.query(renew,10,{from:{id:80,is_bot:false}})]);
  assert.equal(f.actions.status.reason,'unexpected_bot_updates');
  assert.equal(f.submitted.length,1);
});

test('gateway failures permit short polling, invalid API credentials and parameters fail closed',async t=>{
  const f=fixture(t);
  await f.step();
  for (const status of [502,503]) {
    f.failTransport('getUpdates',Object.assign(Error('gateway unavailable'),{status}));
    await f.step();
    assert.equal(f.actions.status.lastError.httpStatus,status);
    assert.equal(f.actions.status.ready,false);
    f.advance(f.actions.status.retryAt-f.now()+1);
  }
  assert.equal(f.actions.status.pollMode,'short');
  await f.step();
  assert.equal(f.pollRequests().at(-1).timeout,2);
  assert.equal(f.actions.status.ready,true);
  for (const status of [400,401,403]) {
    const invalid=fixture(t);
    invalid.failTransport('getUpdates',Object.assign(Error('do not leak request parameters'),{status}));
    await invalid.step();
    assert.equal(invalid.actions.status.ready,false);
    assert.equal(invalid.actions.status.lastError.httpStatus,status);
    assert.equal(invalid.actions.status.retryAt,null);
    invalid.advance(day);
    await invalid.step();
    assert.equal(invalid.pollRequests().length,1);
    assert.equal(invalid.submitted.length,0);
  }
});
