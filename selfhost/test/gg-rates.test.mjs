import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRates, fetchRates } from '../commerce/gg-rates.mjs';

function fixture(change=()=>{}) {
  const files={}, hits=[];
  const manifest={schema_version:2,generated_at:'2026-12-18T00:10:00Z',products:{},sha256:{}};
  const services=[39989,40971,40009];
  for (const id of services) {
    const coverage={covered_countries:1,data_countries:1};
    const source={schema_version:2,serviceid:id,currency:'EUR',coverage,
      units:{calls:'EUR/minute',data:'EUR/MB',sms:'EUR/message'},
      rates:[{country_code:'EE',plmn:'24801',carrier:'Test network',operator:'Test carrier',networks:'45',
        data:0.0019,incoming_call:0,outgoing_call:0.32,outgoing_sms:null,extra:'must not propagate',
        availability:{call_in:true,call_out:true,sms_in:true,sms_out:false}}]};
    change(source,id);
    const name=id+'.json';
    files[name]=JSON.stringify(source);
    manifest.products[id]={...coverage};
    manifest.sha256[name]=createHash('sha256').update(files[name]).digest('hex');
  }
  const request=async (url,opts)=>{
    assert.ok(url.startsWith('https://cdn.jsdelivr.net/gh/esimgg/rates@master/'));
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers,undefined);
    const file=url.split('/').pop();
    hits.push(file);
    return new Response(file==='manifest.json'?JSON.stringify(manifest):files[file]);
  };
  return {request,files,hits,manifest};
}

test('all three EUR tariffs update atomically, without upstream credentials or extra fields',async()=>{
  const f=fixture();
  let time=Date.parse(f.manifest.generated_at)+1000;
  const rates=createRates({request:f.request,now:()=>time});
  const [a,b]=await Promise.all([rates.get(),rates.get()]);
  assert.deepEqual(a,b);
  assert.equal(a.stale,false);
  assert.deepEqual(a.products.map(p=>p.id),[39989,40971,40009]);
  assert.deepEqual(a.products[0].rows[0],{country:'EE',plmn:'24801',carrier:'Test network',operator:'Test carrier',
    networks:'45',data:0.0019,in:0,out:0.32,sms:null,receive:true});
  assert.equal(f.hits.length,4);
  await rates.get();
  assert.equal(f.hits.length,4);
  time+=3600_001;
  await rates.get();
  assert.equal(f.hits.length,5);
  // One lagging CDN file must not partially replace one country or price list.
  f.manifest.sha256['40971.json']='c'.repeat(64);
  time+=3600_001;
  const last=await rates.get();
  assert.equal(last.stale,true);
  assert.deepEqual(last.products,a.products);
  const hits=f.hits.length;
  await rates.get();
  assert.equal(f.hits.length,hits);
  f.manifest.sha256['40971.json']=createHash('sha256').update(f.files['40971.json']).digest('hex');
  time+=300_001;
  assert.equal((await rates.get()).stale,false);
});

test('invalid currency, incomplete, corrupt and regressed provider snapshots are rejected',async()=>{
  for(const change of [s=>s.currency='USD',s=>s.rates=[],s=>s.units.data='EUR/GB',
    s=>s.rates[0].data=-1,s=>s.rates[0].country_code='??',s=>s.rates[0].outgoing_sms='0.25']) {
    await assert.rejects(fetchRates(fixture(change).request));
  }
  const f=fixture();
  f.files['40009.json']+=' ';
  await assert.rejects(fetchRates(f.request));
  await assert.rejects(fetchRates(f.request,{at:Date.parse('2026-12-19T00:00:00Z')}));
});

test('offline reference has full destination and carrier coverage with local map geometry',async()=>{
  const rates=createRates({request:async()=>{throw Error('offline');}});
  const {products,stale}=await rates.get();
  assert.equal(stale,true);
  const map=rates.map();
  assert.deepEqual(products.map(p=>[p.id,new Set(p.rows.map(r=>r.country)).size,p.rows.length]),
    [[39989,145,332],[40971,145,336],[40009,39,102]]);
  for(const {rows} of products) {
    for(const row of rows)assert.match(map[row.country==='AN'?'BQ':row.country],/^M[\d .,aMmZ-]+$/);
  }
  assert.equal(products[0].rows.find(r=>r.country==='CN').out,null);
  assert.equal(products[0].rows.find(r=>r.country==='EE').in,0);
});
