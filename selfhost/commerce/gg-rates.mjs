import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// The same public feed as eSIM.GG's global tables. Never use the private line client here.
const origin = 'https://cdn.jsdelivr.net/gh/esimgg/rates@master/';
const services = [39989, 40971, 40009];
function check(ok) {
  if (!ok) throw Error('Invalid public rate feed');
}
const isPrice = v => v === null || (Number.isFinite(v) && v >= 0);
function network(row) {
  const { country_code, carrier, operator, plmn, networks, data, outgoing_call, incoming_call, outgoing_sms, availability } = row;
  check(/^[A-Z]{2}$/.test(country_code) && /^\d{5,6}$/.test(plmn) && /^[2345]*$/.test(networks));
  check([carrier,operator].every(s=>typeof s==='string' && s.length<=512));
  check([data,outgoing_call,incoming_call,outgoing_sms].every(isPrice));
  check(['call_in','call_out','sms_in','sms_out'].every(k=>typeof availability[k]==='boolean'));
  return { country:country_code, carrier, operator, plmn, networks, data,
    out:availability.call_out ? outgoing_call : null, in:availability.call_in ? incoming_call : null,
    sms:availability.sms_out ? outgoing_sms : null, receive:availability.sms_in };
}

export async function fetchRates(request=fetch, previous) {
  const signal = AbortSignal.timeout(9000);
  async function read(file, digest) {
    const res = await request(origin+file,{redirect:'error',signal});
    check(res.ok && Number(res.headers.get('content-length') || 0) <= 2_000_000);
    const bytes = Buffer.from(await res.arrayBuffer());
    check(bytes.length<=2_000_000 && (!digest || createHash('sha256').update(bytes).digest('hex')===digest));
    return JSON.parse(bytes.toString('utf8'));
  }
  const manifest = await read('manifest.json');
  const at=Date.parse(manifest.generated_at);
  check(manifest.schema_version===2 && Number.isFinite(at) && at>=(previous?.at||0));
  const hashes = services.map(id=>manifest.sha256[id+'.json']);
  check(hashes.every(h=>/^[0-9a-f]{64}$/.test(h)));
  if (previous && hashes.every((h,i)=>previous.hashes[i]===h)) return {...previous,at};
  const products = await Promise.all(services.map(async(id,index)=>{
    const source=await read(id+'.json',hashes[index]);
    check(source.schema_version===2 && source.serviceid===id && source.currency==='EUR' &&
      source.units.data==='EUR/MB' && source.units.calls==='EUR/minute' && source.units.sms==='EUR/message');
    const rows=source.rates.map(network);
    const count=new Set(rows.map(r=>r.country)).size;
    const withData=new Set(rows.filter(r=>r.data!==null).map(r=>r.country)).size;
    check(count>0 && count===manifest.products[id].covered_countries && count===source.coverage.covered_countries &&
      withData===manifest.products[id].data_countries && withData===source.coverage.data_countries);
    return { id, rows };
  }));
  return { at, hashes, products };
}

// Publish a complete generation only. Neither a failed download nor a partially updated
// CDN can replace the previous verified tariffs. Coalesce requests across signed-in users.
export function createRates({request=fetch,now=Date.now}={}) {
  let cache, pending, nextCheck=0, stale=false, world;
  async function update() {
    try {
      cache=await fetchRates(request,cache);
      stale=false;
      nextCheck=now()+3600_000;
    } catch {
      stale=true;
      nextCheck=now()+300_000;
    } finally { pending=null; }
  }
  return {
    async get() {
      cache ??= JSON.parse(readFileSync(new URL('./gg-rate-snapshot.json',import.meta.url),'utf8'));
      if (now()>=nextCheck) {
        pending ??= update();
        let timer;
        try {
          await Promise.race([pending,new Promise(resolve=>{timer=setTimeout(resolve,1500);})]);
        } finally { clearTimeout(timer); }
      }
      return { at:cache.at, products:cache.products, stale:stale || !!pending || now()-cache.at>48*3600_000 };
    },
    map() {
      return world ??= JSON.parse(readFileSync(new URL('./gg-world.json',import.meta.url),'utf8'));
    }
  };
}
