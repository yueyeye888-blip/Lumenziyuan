import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createSaleNotices } from '../commerce/sale-notices.mjs';
import { createWallet } from '../commerce/wallet.mjs';

function setup(t) {
  const db=new DatabaseSync(':memory:');
  const d1=new DatabaseSync(':memory:');
  const wallet=createWallet(db);
  const mf={async getD1Database(){
    return {prepare(sql) {
      const statement=d1.prepare(sql);
      const bind=(...args)=>({async all(){return {results:statement.all(...args)};}});
      return {bind,...bind()};
    }};
  }};
  const events=[];
  const config={bindings:{TELEGRAM_ESIM_BOT_TOKEN:'local-mock',TELEGRAM_ESIM_CHAT_ID:'9',TELEGRAM_DIRECT_ACTOR_ID:'9'}};
  const identities={list:()=>[{id:'A',email:'customer@example.invalid'}]};
  const state={timestamp:Date.parse('2026-12-17T05:45:00.000Z'),fail:false};
  const now=()=>state.timestamp;
  const request=async(url,options)=>{
    assert.equal(url,'https://api.telegram.org/botlocal-mock/sendMessage');
    const item=JSON.parse(options.body);
    assert.equal(item.chat_id,'9');
    assert.equal(item.protect_content,true);
    if(state.fail) return Response.json({ok:false,parameters:{retry_after:45}},{status:429});
    events.push(item.text);
    return Response.json({ok:true});
  };
  const start=()=>createSaleNotices({db,config,mf,identities,request,now,sleep:async()=>{}});
  t.after(()=>{db.close();d1.close();});
  return {db,d1,events,config,state,now,start,wallet};
}

test('one private notice per order, all sources including direct supplier and new wallet products',async t=>{
  const {db,d1,events,state,start,now}=setup(t);
  const n=start();
  state.timestamp+=5000;
  const iso=new Date(now()).toISOString();
  d1.exec(`CREATE TABLE esim_purchase_orders(id TEXT,user_id TEXT,status TEXT,amount INTEGER,lines TEXT,created_at TEXT);
    INSERT INTO esim_purchase_orders VALUES('p','A','allocating',10000,'[{"name":"plan","count":3,"private":"private-marker"}]','${iso}'),
      ('old','A','ready',110000,'[]','2026-01-01'),('incomplete','A','uncertain',200000,'[]','${iso}');
    CREATE TABLE esim_renewal_lines(id TEXT,user_id TEXT,plan_name TEXT,status TEXT,amount INTEGER,created_at TEXT,updated_at TEXT);
    INSERT INTO esim_renewal_lines VALUES('r','A','Direct SIM','succeeded',4400,'${iso}','${iso}');
    CREATE TABLE warehouse_inventory(id TEXT, product_name TEXT, claimed_at TEXT, email_status TEXT,claimed_by_user_id TEXT,status TEXT);
    CREATE TABLE warehouse_allocation_items(id TEXT, order_id TEXT);
    INSERT INTO warehouse_allocation_items VALUES('w1','stock:A:box'),('w2','stock:A:box');
    INSERT INTO warehouse_inventory VALUES('w1','Stock','${iso}','sent','A','claimed'),('w2','Stock','${iso}','failed','A','claimed');
    CREATE TABLE address_orders(request_no TEXT,user_id TEXT,template_name TEXT,status TEXT,created_at TEXT,recipient_email TEXT);
    INSERT INTO address_orders VALUES('a','A','Service','queued','${iso}','private-marker');
  `);
  db.exec(`CREATE TABLE stock_orders(id TEXT, user_id TEXT, state TEXT, unit_raw INT, quantity INT);
    INSERT INTO stock_orders VALUES('stock:A:box','A','fulfilled',20000,2);
    CREATE TABLE archive_downloads(receipt TEXT, user_id TEXT, state TEXT);
    INSERT INTO archive_downloads VALUES('private-marker','A','started');
    CREATE TABLE address_bills(id TEXT, request_no TEXT, user_id TEXT, state TEXT);
    INSERT INTO address_bills VALUES ('address:a','a','A','spent');
    CREATE TABLE tgx_orders(id TEXT, request_no TEXT, user_id TEXT, commodity_name TEXT,status TEXT,quantity INTEGER,created_at INTEGER, secret TEXT);
    INSERT INTO tgx_orders VALUES ('tg','digital','A','Other item','delivered',2,${now()},'private-marker');
    CREATE TABLE gg_orders(id TEXT,user_id TEXT,amount INTEGER,quantity INTEGER,created_at INTEGER);
    CREATE TABLE gg_openings(id TEXT,user_id TEXT,state TEXT,created_at INTEGER);
    INSERT INTO gg_orders VALUES('GG-01','A',100000,1,${now()});
    INSERT INTO gg_openings VALUES('GG-02','A','pending',${now()});`);
  for(const [ref,delta] of [['p',10000],['stock:A:box',40000],['template-download:private-marker',50000],['address:a',100000],
    ['tgx:tg',100000],['gg:GG-01',100000],['future:private-marker',1000]]) {
    db.prepare("INSERT INTO wallet_entries VALUES(?,'A',?,'Product',NULL,?)").run('spend:'+ref,-delta,now());
  }
  db.prepare("INSERT INTO wallet_entries VALUES('deposit','A',150000,'Top up',NULL,?)").run(now());
  await Promise.all([n.flush(),n.flush()]);
  const content=events.join('|');
  for(const text of ['eSIM 流量','eSIM 续订','爱沙尼亚手机号','库存商品','模版下载','地址生成订单','数字商品','商品消费']) assert.ok(content.includes(text),text);
  assert.equal(events.length,8);
  assert.match(content,/13:45:05/);
  assert.match(content,/c•••@example.invalid/);
  assert.doesNotMatch(content,/customer@|private-marker|GG-02|incomplete|old|Top up/);
  d1.exec("UPDATE esim_purchase_orders SET status='ready' WHERE id='p'");
  await start().flush();
  assert.equal(events.length,8);
  assert.equal(db.prepare('SELECT count(*) n FROM sale_notice_queue WHERE message IS NOT NULL').get().n,0);
});
test('no history replay, retries survive restart, no messages to a different chat',async t=>{
  const {db,events,state,config,now,start}=setup(t);
  db.prepare("INSERT INTO wallet_entries VALUES('spend:old','A',-10000,'past',NULL,?)").run(now()-100);
  const first=start();
  await first.flush();
  assert.equal(events.length,0);
  state.timestamp+=100;
  db.prepare("INSERT INTO wallet_entries VALUES('spend:fresh','A',-10000,'current',NULL,?)").run(now());
  state.fail=true;
  await first.flush();
  state.fail=false;
  const restarted=start();
  await restarted.flush();
  assert.equal(events.length,0);
  state.timestamp+=60_000;
  config.bindings.TELEGRAM_ESIM_CHAT_ID='5';
  await start().flush();
  assert.equal(events.length,0);
  await restarted.flush();
  assert.equal(events.length,1);
  await restarted.flush();
  assert.equal(events.length,1);
});
