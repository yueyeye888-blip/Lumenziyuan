import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {createWallet} from '../commerce/wallet.mjs';
import {createGgStore} from '../commerce/esim-gg.mjs';
import {createTelegramDirectActions} from '../resource-operations/esim-telegram-actions.mjs';
import {profile,fingerprint} from '../commerce/gg-profile.mjs';
import {airtimeFor} from '../commerce/gg-airtime.mjs';
import JSZip from '../resource-operations/jszip.cjs';

const owner={id:'owner',email:'owner@example.invalid',role:'admin',enabled:true};
const buyer={id:'buyer',email:'buyer@example.invalid',role:'customer'};
const privateLine=n=>({number:'3720000000'+n,msisdn:'3720000000'+n,iccid:'890000000000000000'+n,
  id:'9876543210123456789',status:'active',type:'global',balance_precise:'0.0000',
  detail:{lpa:'LPA:1$example.invalid$qa-'+n,pin:'0004',pin2:'0541',puk:'03232323',puk2:'04343434'},
  api_key:'secret-gg-line',callback_url:'https://example.invalid/private',last_mcc:'123',title:'=1+1',nickname:'My QA',
  date_first_use_ts:1700000000000,validity:1800000000000,guaranteed_date:1799600000000,provider:'Example',
  services:{sms:'on',call_waiting:'off',gprs:'on'},service_controls:{available:true},qr_replacement_fee_eur:2});
const key='200:private';
const session={botKey:createHash('sha256').update(key).digest('hex'),botId:'200',botToken:key,actor:'55',chatId:'55',user:owner};
const call=(data,chat=55,id=200)=>({id:'c1',from:{id:chat,is_bot:false},data,
  message:{message_id:id,date:1900000010,chat:{type:'private',id:chat},from:{is_bot:true,id:200}}});
function fixture(t) {
  const db=new DatabaseSync(':memory:');
  const wallet=createWallet(db);
  wallet.credit({userId:buyer.id,amountRaw:500000,reference:'init'});
  const config={bindings:{SETTINGS_ENCRYPTION_KEY:randomBytes(32).toString('base64'),RESOURCE_ADMIN_EMAILS:owner.email,
    TELEGRAM_DIRECT_ACTIONS:'1',TELEGRAM_ESIM_BOT_TOKEN:key,TELEGRAM_ESIM_CHAT_ID:'55',TELEGRAM_DIRECT_ACTOR_ID:'55'}};
  const lines=[privateLine(1),{...privateLine(2),balance_precise:'2.00'}];
  const settings={resale:true,mode:'new',apiKey:'eg_u_test',initial:[fingerprint(profile(lines[0]))],reserved:[fingerprint(profile(lines[0]))]};
  const state={now:Date.parse('2030-01-01T05:42:00Z'),calls:[],messages:[],mode:'ok',funds:12,updates:[]};
  const now=()=>state.now;
  const request=async(url,init)=>{
    if(state.offline)throw Error('Offline');
    assert.ok(url.startsWith('https://api.esim.gg/api/'));
    const path=url.split('/api/')[1],num=init.headers['X-MSISDN'];
    const line=lines.find(l=>l.number===num);
    const body=init.body?JSON.parse(init.body):null;
    if(path==='line/all') return Response.json({lines});
    if(path==='line/get_line')return Response.json({line});
    if(path==='line/status')return Response.json({currency:'EUR',balance_precise:line.balance_precise,msisdn:num});
    if(path==='wallet/balance?currency=eur')return Response.json({balance:state.funds,currency:'EUR'});
    if(path==='number/search')return Response.json({success:true,search:[{msisdn:lines[0].number,price:0},{msisdn:privateLine(3).number,price:0}]});
    if(path==='checkout/new_line'){
      assert.equal(body.msisdn,privateLine(3).number);
      lines.push(privateLine(3));return Response.json({success:true});
    }
    if(path==='checkout/recharge'){
      assert.equal(init.method,'POST');assert.equal(num,body.msisdn);assert.equal(body.payment_method,'wallet');
      state.calls.push(body);
      if(state.mode==='delayed')return Response.json({success:true,payment_amount:body.recharge_amount,vat_amount:0});
      if(state.mode==='timeout')throw Error('Timeout');
      if(state.mode==='reject')return Response.json({error:'declined'},{status:400});
      line.balance_precise=(Number(line.balance_precise)+Number(body.recharge_amount)).toFixed(4);
      return Response.json({success:true,payment_amount:body.recharge_amount,vat_amount:0,redirect_url:'https://example.invalid/ignored'});
    }
    throw Error('Unexpected route');
  };
  const transport=async(token,method,payload)=>{
    assert.equal(token,key);
    if(method==='getMe')return {id:200,is_bot:true};
    if(method==='getChat')return {type:'private',id:55};
    if(method==='getWebhookInfo')return {url:''};
    if(method==='getUpdates')return state.updates.splice(0);
    state.messages.push({method,payload});
    return {message_id:199+state.messages.filter(m=>m.method==='sendMessage').length};
  };
  const create=()=>createGgStore({config,db,wallet,request,admin:u=>u===owner,settings,now});
  const store=create();
  const read=(action,body,user=owner)=>store.handle(user,action,body?'POST':'GET',()=>body);
  const top=(n=1,amount='1.00')=>({requestId:randomUUID(),id:profile(privateLine(n)).id,amount});
  t.after(()=>db.close());
  return {store,read,create,top,state,db,wallet,lines,transport,config,now,service:airtimeFor(config)};
}

test('direct-only retail never allocates owned numbers; all line fields, saved snapshot and wide workbook',async t=>{
  const f=fixture(t);
  await f.store.reconcile();
  const inv=await f.read('inventory',{});
  assert.equal(inv.items.length,2);assert.equal(inv.listed,0);
  assert.equal(inv.items.filter(i=>i.reserved).length,1);
  assert.equal((await f.read('market',null,buyer)).onDemand,true);
  await assert.rejects(f.read('list',{ids:[inv.items[0].id],listed:true}),{status:403});
  const body={requestId:randomUUID(),quantity:1,quotedRaw:100000,fulfilment:'stock'};
  await assert.rejects(f.read('buy',body,buyer),{status:409});
  const bought=await f.read('buy',{...body,fulfilment:'new'},buyer);
  assert.equal(bought.items[0].number,privateLine(3).number);
  assert.equal(f.wallet.balance(buyer.id),400000);
  const purchased=await f.read('detail',{id:bought.items[0].id},buyer);
  assert.ok(!purchased.line.info && !purchased.history && !purchased.canRecharge);
  assert.equal(f.db.prepare("SELECT count(*) n FROM gg_empty WHERE closed IS NULL").get().n,2);
  const data=await f.read('detail',{id:inv.items[0].id});
  assert.equal(data.line.info.last_mcc,'123');assert.equal(data.line.services.call_waiting,'off');
  assert.doesNotMatch(JSON.stringify(data),/secret-gg-line|callback_url|api_key/);
  assert.equal(f.db.prepare("SELECT count(*) n FROM gg_line_cache WHERE instr(sealed,'LPA:')>0").get().n,0);
  const zip=await JSZip.loadAsync(await f.read('export',{ids:inv.items.map(i=>i.id)}));
  const sheet=await zip.file('xl/worksheets/sheet1.xml').async('string');
  assert.match(sheet,/r="AA1"/);assert.match(sheet,/ref="A1:[A-Z]{2}3"/);
  assert.match(sheet,/My QA/);assert.match(sheet,/0004/);assert.doesNotMatch(sheet,/secret-gg-line|<f>|callback_url/);
  f.state.offline=true;
  const offline=await f.create().handle(owner,'inventory','POST',()=>({refresh:true}));
  assert.equal(offline.stale,true);assert.equal(offline.items.length,3);
});

test('custom owner-only EUR top-up is idempotent, checks sufficient provider funds, no site debits',async t=>{
  const f=fixture(t);await f.store.reconcile();
  const request=f.top(2,'2.35');
  await assert.rejects(f.read('airtime',request,buyer),{status:403});
  for (const value of ['0','1.505','-1','1e5','Infinity',1,{},'']) await assert.rejects(f.read('airtime',{...request,amount:value}),{status:400});
  const [a,b]=await Promise.all([f.read('airtime',request),f.read('airtime',request)]);
  assert.equal(a.id,b.id);assert.equal(a.state,'credited');assert.equal(a.after,4.35);
  assert.equal(f.state.calls[0].recharge_amount,'2.35');
  assert.equal(f.wallet.balance(buyer.id),500000);
  await assert.rejects(f.read('airtime',f.top(2)),{status:409});
  f.state.funds=0;
  assert.equal((await f.read('airtime',f.top())).reason,'wallet');
  assert.equal(f.state.calls.length,1);
});

test('an upstream payment receipt without confirmed airtime never displays false success',async t=>{
  const f=fixture(t);
  await f.store.reconcile();
  f.state.mode='delayed';
  const r=await f.read('airtime',f.top());
  assert.equal(r.state,'review');assert.equal(r.reason,'pending_credit');
  await assert.rejects(f.read('airtime',f.top()),{status:409});
  assert.equal(f.state.calls.length,1);
});

test('uncertain recharge persists, is never resubmitted, then reflects observed increase',async t=>{
  const f=fixture(t);await f.store.reconcile();f.state.mode='timeout';
  const result=await f.read('airtime',f.top());
  assert.equal(result.state,'review');
  const store=f.create();
  await assert.rejects(store.handle(owner,'airtime','POST',()=>f.top()),{status:409});
  f.lines[0].balance_precise='1';
  await store.reconcile();
  assert.equal(f.service.history(f.top().id)[0].state,'observed');
  assert.equal(f.state.calls.length,1);
});

test('Telegram verifies actor, original message and balance, handles replay and web races', async t=>{
  const f=fixture(t);
  await f.store.reconcile();
  await f.service.drain(session,f.transport);
  const first=f.state.messages[0].payload;
  const btn=first.reply_markup.inline_keyboard[0][0];
  assert.match(btn.text,/€1/);assert.ok(btn.callback_data.length<=64);
  assert.doesNotMatch(first.text,/LPA:|api_key/);
  assert.ok(!first.text.includes(privateLine(1).number));
  assert.ok(!f.service.click(session,call(btn.callback_data,56)).run);
  assert.ok(!f.service.click(session,call(btn.callback_data,55,201)).run);
  f.state.now+=5000;
  const action=f.service.click(session,call(btn.callback_data));
  assert.ok(!f.service.click(session,call(btn.callback_data)).run);
  await assert.rejects(f.read('airtime',f.top()),{status:409});
  await action.run(()=>true);
  await f.service.drain(session,f.transport);
  assert.equal(f.state.messages.at(-1).method,'editMessageText');
  assert.match(f.state.messages.at(-1).payload.text,/已充值/);
  assert.equal(f.state.calls.length,1);assert.equal(f.state.calls[0].recharge_amount,'1.00');
  assert.ok(!f.service.click(session,call(btn.callback_data)).run);
  await delay(1);
  f.state.now+=240000;
  f.lines[0].balance_precise='0';await f.store.reconcile();
  await f.service.drain(session,f.transport);
  assert.equal(f.state.messages.length,3);
  const next=f.state.messages.at(-1).payload.reply_markup.inline_keyboard[0][0];
  f.lines[0].balance_precise='0.90';
  await f.service.click(session,call(next.callback_data,55,201)).run(()=>true);
  assert.equal(f.state.calls.length,1);
});

test('one long-poll consumer routes the new buttons and respects restart recovery guard',async t=>{
  const f=fixture(t);
  const root=mkdtempSync(join(tmpdir(),'gg-bot-'));
  mkdirSync(join(root,'data'));
  const opts={root,config:f.config,transport:f.transport,currentAdmin:()=>owner,loadSharedSettings:async()=>({botToken:'100:shared'}),
    purchases:{},watches:{},overview:async()=>({}),autoStart:false,now:f.now};
  await f.store.reconcile();
  const first=createTelegramDirectActions(opts);
  await first.runOnce();await first.close();
  const btn=f.state.messages[0].payload.reply_markup.inline_keyboard[0][0];
  f.config.bindings.TELEGRAM_ESIM_RECOVERY_RECONFIRM='1';
  const bot=createTelegramDirectActions(opts);
  t.after(async()=>{await bot.close();rmSync(root,{recursive:true,force:true});});
  f.state.now+=5000;
  f.state.updates.push({update_id:12,callback_query:call(btn.callback_data)});
  await bot.runOnce();await bot.runOnce();
  assert.equal(f.state.calls.length,0);
  f.state.updates.push({update_id:13,callback_query:call(btn.callback_data)});
  await bot.runOnce();
  for(let i=0;i<20 && !f.state.calls.length;i++) await delay(10);
  assert.equal(f.state.calls.length,1);
  assert.equal(bot.status.reason,'ready');
});
