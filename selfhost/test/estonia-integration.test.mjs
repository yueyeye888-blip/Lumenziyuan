import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import JSZip from '../resource-operations/jszip.cjs';
import { createWallet } from '../commerce/wallet.mjs';
import { createGgStore } from '../commerce/esim-gg.mjs';
import { profile, fingerprint, qrPng } from '../commerce/gg-profile.mjs';
import { listPurchaseHistory, purchaseDetail } from '../commerce/purchase-history.mjs';

const user={id:'buyer',email:'bb@example.invalid',role:'customer'};
const owner={id:'owner',email:'owner@example.invalid',role:'admin'};
const other={id:'other',email:'other@example.invalid',role:'customer',discountBps:8000};
const fake=n=>({number:'3720000000'+n,iccid:'890000000000000000'+n,status:'active',type:'global',api_key:'private-upstream',
  detail:{lpa:'LPA:1$example.invalid$synthetic-'+n,pin:'0001',pin2:'0002',puk:'00000003',puk2:'00000004'},
  date_last_use_ts:1796908589000,validity:1828444589000,balance_precise:'1.2100',services:{voice:'on',sms:'off'}});
const order=(quantity=1,fulfilment='stock')=>({requestId:randomUUID(),quotedRaw:100000*quantity,quantity,fulfilment});
function fixture(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const wallet=createWallet(db);
  for (const u of [user,other]) wallet.credit({userId:u.id,amountRaw:500000,reference:u.id});
  const config={bindings:{RESOURCE_ADMIN_EMAILS:owner.email,SETTINGS_ENCRYPTION_KEY:randomBytes(32).toString('base64')}};
  const state={lines:[fake(1),fake(2),fake(3)],calls:[],mode:'normal'};
  const settings={apiKey:'eg_u_dummy',resale:true,mode:'after-stock',initial:state.lines.slice(0,2).map(i=>fingerprint(profile(i)))};
  async function request(path,opts) {
    assert.ok(path.startsWith('https://api.esim.gg/api/'));
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.Authorization,'Bearer eg_u_dummy');
    const key=path.split('/api/')[1];
    state.calls.push(key);
    if(key==='line/all')return Response.json({lines:state.lines});
    if(key==='wallet/balance?currency=eur')return Response.json({balance:10,currency:'EUR'});
    if(key==='line/get_line')return Response.json({line:state.lines.find(l=>l.number===opts.headers['X-MSISDN'])});
    if(key==='number/search'){
      assert.deepEqual(JSON.parse(opts.body),{search:'372',type:'global',zero_price_only:true});
      return Response.json({success:true,search:[{msisdn:fake(5).number,price:7},{msisdn:fake(1).number,price:0},{msisdn:fake(4).number,price:0}]});
    }
    if(key==='checkout/new_line'){
      assert.deepEqual(JSON.parse(opts.body),{msisdn:fake(4).number,payment_method:'wallet',recharge_amount:'1.00'});
      if(state.mode==='offline')throw Error('Uncertain');
      if(state.mode==='reject')return Response.json({error:'rejected'},{status:400});
      state.lines.push(fake(4));
      return Response.json({success:true});
    }
    throw Error('Unexpected provider call');
  }
  const create=()=>createGgStore({config,db,wallet,settings,request,admin:u=>u===owner});
  const store=create();
  const read=(u,action,data)=>store.handle(u,action,data?'POST':'GET',()=>data);
  return {db,wallet,state,store,read,create,settings};
}

test('API inventory is opt-in, EUR airtime separate from 10 U retail, admin listing and scoped ZIP export',async t=>{
  const {read,wallet,db,state}=fixture(t);
  const market=await read(user,'market');
  assert.equal(market.available,2);
  assert.equal(market.unitRaw,100000);
  assert.equal((await read(other,'stock')).unitRaw,80000);
  assert.equal(JSON.stringify(market).includes('372000'),false);
  const {items,balance}=await read(owner,'inventory',{});
  assert.equal(balance,10);
  assert.equal(items.length,3);
  assert.equal(items[2].state,'private');
  assert.equal(items[0].validUntil,new Date(fake(1).validity).toISOString());
  assert.ok(!/pin|lpa|api_key/.test(JSON.stringify(items)));
  await assert.rejects(read(user,'inventory',{}),{status:403});
  await assert.rejects(read(user,'list',{ids:[items[2].id],listed:true}),{status:403});
  await read(owner,'list',{ids:[items[2].id],listed:true});
  assert.equal((await read(user,'stock')).available,3);
  await read(owner,'list',{ids:[items[2].id],listed:false});
  await assert.rejects(read(user,'buy',{...order(),quotedRaw:1}),{status:409});
  const body=order(2);
  const [a,b]=await Promise.all([read(user,'buy',body),read(user,'buy',body)]);
  assert.equal(a.id,b.id);
  assert.equal(wallet.balance(user.id),300000);
  assert.equal(a.items.length,2);
  const offer=await read(user,'offer');
  assert.equal(offer.unitRaw,100000);
  assert.equal(offer.balanceRaw,300000);
  assert.equal('mine' in offer,false);
  assert.equal((await read(user,'market')).mine.length,2);
  assert.equal((await read(other,'market')).mine.length,0);
  assert.equal((await read(user,'stock')).available,0);
  const records=await listPurchaseHistory({db,userId:user.id,category:'estonia'});
  assert.equal(records.records[0].id,a.id);
  assert.equal(records.records[0].amountRaw,200000);
  assert.equal((await purchaseDetail({db,userId:user.id,id:a.id,kind:'gg_line'})).orderNo,a.id);
  await assert.rejects(read(other,'order',{id:a.id}),{status:404});
  await assert.rejects(read(other,'detail',{id:a.items[0].id}),{status:404});
  await assert.rejects(read(user,'export',{ids:[items[0].id,items[2].id]}),{status:404});
  const d=await read(user,'detail',{id:a.items[0].id});
  assert.equal(d.line.pin,'0001');
  assert.equal(d.line.lpa,fake(1).detail.lpa);
  assert.equal(d.live,true);
  assert.ok(d.qr.startsWith('data:image/png;base64,iVBOR'));
  assert.ok(!JSON.stringify(d).includes('private-upstream'));
  const zip=await JSZip.loadAsync(await read(user,'export',{ids:a.items.map(i=>i.id)}));
  const sheet=await zip.file('xl/worksheets/sheet1.xml').async('string');
  assert.ok(sheet.includes('00000004') && sheet.includes(fake(1).iccid) && !sheet.includes(fake(3).number));
  assert.deepEqual(await zip.file('xl/media/qr2.png').async('nodebuffer'),qrPng(fake(2).detail.lpa));
  assert.equal(db.prepare("SELECT count(*) n FROM gg_deliveries WHERE instr(sealed,'LPA:1')>0").get().n,0);
  assert.ok(!state.calls.includes('checkout/new_line'));
  await assert.rejects(read(owner,'list',{ids:[items[0].id],listed:true}),{status:409});
});

test('unchanged quote required, duplicate sales blocked and replaced profiles withheld',async t=>{
  const {read,state,wallet}=fixture(t);
  await read(user,'stock');
  state.lines[0].detail.lpa='LPA:1$example.invalid$changed';
  const answers=await Promise.allSettled([read(user,'buy',order()),read(other,'buy',{...order(),quotedRaw:80000})]);
  assert.equal(answers.filter(x=>x.status==='fulfilled').length,1);
  assert.ok(wallet.balance(user.id)+wallet.balance(other.id)>=900000);
  assert.equal((await read(user,'stock')).onDemand,false);
  assert.equal(state.calls.includes('checkout/new_line'),false);
});

for (const mode of ['normal','offline','reject']) test('stock-first opening, no duplicate checkout on '+mode, async t=>{
  const {read,state,wallet,create,db}=fixture(t);
  state.mode=mode;
  const request=order(1,'new');
  await assert.rejects(read(user,'buy',request),{status:409});
  await read(user,'buy',order(2));
  assert.equal((await read(user,'stock')).onDemand,true);
  if(mode==='reject'){
    await assert.rejects(read(user,'buy',request),{status:422});
    assert.equal(wallet.balance(user.id),300000);
    assert.equal(wallet.snapshot(user.id).heldRaw,0);
    await assert.rejects(read(user,'buy',request),{status:422});
  }else{
    const opened=await read(user,'buy',request);
    if(mode==='offline'){
      assert.equal(opened.pending,true);
      assert.equal(wallet.snapshot(user.id).heldRaw,100000);
      assert.equal((await read(user,'buy',request)).id,opened.id);
      await assert.rejects(read(user,'buy',order(1,'new')),{status:409});
      state.lines.push(fake(4));
      const restarted=create();
      await restarted.reconcile();
      await restarted.reconcile();
      assert.equal(db.prepare('SELECT count(*) AS n FROM gg_orders').get().n,2);
    }else assert.equal(opened.items[0].number,fake(4).number);
    assert.equal((await read(user,'buy',request)).id,opened.id);
    assert.equal(wallet.snapshot(user.id).heldRaw,0);
    assert.equal(wallet.balance(user.id),200000);
  }
  assert.equal(state.calls.filter(x=>x==='checkout/new_line').length,1);
});

test('admin lines use allocation time, numeric tie breaks and matching QR order regardless of selection order',async t=>{
  const {read,state}=fixture(t);
  const recent='2026-12-13T08:42:17';
  Object.assign(state.lines[0],{id:'9007199254740993',assigned_at:'2026-11-25T23:59:59',date_last_use_ts:2000000000000});
  Object.assign(state.lines[1],{id:'9007199254740995',assigned_at:recent});
  Object.assign(state.lines[2],{id:'9007199254740996',assigned_at:recent});
  state.lines.push({...fake(4),assigned_at:'bad timestamp'},fake(5));
  const first=await read(owner,'inventory',{});
  const ordered=[3,2,1,4,5];
  assert.deepEqual(first.items.map(i=>i.number),ordered.map(n=>fake(n).number));
  assert.deepEqual(first.items.map(i=>i.purchasedAt),[recent,recent,'2026-11-25T23:59:59',null,null]);
  assert.deepEqual(first.items.slice(0,3).map(i=>i.state),['private','listed','listed']);
  state.lines.reverse();
  const again=await read(owner,'inventory',{refresh:true});
  assert.deepEqual(again.items,first.items);
  const selection=first.items.map(i=>i.id).reverse();
  const zip=await JSZip.loadAsync(await read(owner,'export',{ids:selection}));
  const sheet=await zip.file('xl/worksheets/sheet1.xml').async('string');
  const rows=sheet.split('<row ').slice(2);
  assert.equal(rows.length,ordered.length);
  for (const [index,n] of ordered.entries()) {
    assert.ok(rows[index].includes(fake(n).number) && rows[index].includes(fake(n).iccid));
    const png=await zip.file('xl/media/qr'+(index+1)+'.png').async('nodebuffer');
    assert.deepEqual(png,qrPng(fake(n).detail.lpa));
  }
});

test('buyers see checkout order even when upstream assignment order differs and export clicks are reversed',async t=>{
  const {read,state,db}=fixture(t);
  state.lines[0].assigned_at='2026-12-01T10:00:00';
  state.lines[1].assigned_at='2026-10-01T04:00:00';
  const first=await read(user,'buy',order());
  const second=await read(user,'buy',order());
  const start=Date.UTC(2026,11,15,10);
  const setTime=db.prepare('UPDATE gg_orders SET created_at=? WHERE id=?');
  setTime.run(start,first.id);
  setTime.run(start+2000,second.id);
  const {mine}=await read(user,'market');
  assert.deepEqual(mine.map(i=>[i.order,i.purchasedAt]),[[second.id,start+2000],[first.id,start]]);
  assert.equal(mine[0].number,fake(2).number);
  const ids=mine.map(line=>line.id).reverse();
  await assert.rejects(read(other,'export',{ids}),{status:404});
  const zip=await JSZip.loadAsync(await read(user,'export',{ids}));
  const xml=await zip.file('xl/worksheets/sheet1.xml').async('string');
  assert.ok(xml.indexOf(fake(2).number)<xml.indexOf(fake(1).number));
  assert.deepEqual(await zip.file('xl/media/qr1.png').async('nodebuffer'),qrPng(fake(2).detail.lpa));
  assert.ok(!xml.includes('2026-10-01'));
});
