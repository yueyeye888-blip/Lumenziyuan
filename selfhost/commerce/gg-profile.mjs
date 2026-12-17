import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { makeQrWorkbook } from '../resource-operations/esim-export.mjs';
import { qrcode } from './vendor/qrcode.mjs';
import { fault } from './wallet.mjs';

export const hash = value => createHash('sha256').update(value).digest('hex');
export const fingerprint = line => hash([line.number,line.iccid,line.lpa].join('|'));
const digits = (value,n) => typeof value === 'string' && value.length === n && /^\d+$/.test(value) ? value : '';
const time = n => Number.isFinite(n) && n>0 && n<1e14 ? new Date(n<1e11 ? n*1000 : n).toISOString() : null;
const stamp = date => date ? new Intl.DateTimeFormat('sv-SE',{ timeZone:'Asia/Singapore', dateStyle:'short',timeStyle:'medium' }).format(new Date(date)) : '';

// Never persist the raw upstream object. It contains line management keys and callbacks.
const safe = value => typeof value==='string' || typeof value==='number' || typeof value==='boolean'
  ? String(value).replace(/[\u0000-\u001f]/g,' ').slice(0,512) : null;
function publicObject(value) {
  if (value == null || typeof value !== 'object') return safe(value);
  const output={};
  for (const key of ['id','name','title','type','status','active','duration','volume','total','available',
    'expires_at','valid_until','remaining','used','start_date','end_date','created_at','updated_at','price','fee','currency'])
    if (safe(value[key])!=null) output[key]=safe(value[key]);
  return Object.keys(output).length ? JSON.stringify(output) : null;
}

// Site-managed numbers have two separate identities. Only deliver an order when both match.
// Preserve supplier text for timestamps without a timezone instead of assuming a timezone.
export function profile(input) {
  const number = String(input?.number || '').replace(/^\+/,'');
  const iccid = String(input?.iccid || '');
  if (!/^372\d{7,8}$/.test(number) || (iccid && !/^\d{16,22}$/.test(iccid))) return null;
  const d = input.detail || {};
  const lpa = typeof d.lpa === 'string' && /^LPA:1\$[a-z0-9.-]{1,180}\$[a-z0-9-]{1,160}(?:\$[0-9.]*)?(?:\$1)?$/i.test(d.lpa) ? d.lpa : '';
  const fee = input.balance_precise ?? input.balanceN ?? input.balance;
  const status = /^[a-z_]{2,30}$/i.test(input.status) ? input.status.toLowerCase() : 'unknown';
  const info=Object.fromEntries(['id','msisdn','title','nickname','assigned_at','provider','type','profile_type',
    'service_id','last_mcc','last_seen_country','autoRenew','in_service','badge_id','icon_index',
    'qr_replacement_fee_eur','qr_replacement_fee','qr_replacement_price_tier','qr_replacement_pricing_year',
    'qr_replacement_number_this_year','qr_replacement_successful_count_this_year','qr_replacement_last_replaced_at',
    'qr_replacement_days_since_last'].map(k=>[k,safe(input[k])]));
  Object.assign(info,{
    package:publicObject(input.package),qr_replacement_request:publicObject(input.qr_replacement_request),
    first_use:stamp(time(input.date_first_use_ts)) || safe(input.date_first_use),
    guaranteed:stamp(time(input.guaranteed_date)) || null,
    controls_available:safe(input.service_controls?.available),
    controls_at:safe(input.service_controls?.available_at),
  });
  return { id: hash(number+'|'+iccid), number, iccid, lpa, status, info,
    pin: digits(d.pin,4), pin2: digits(d.pin2,4), puk: digits(d.puk,8), puk2: digits(d.puk2,8),
    balance: /^-?\d{1,10}(\.\d{1,8})?$/.test(String(fee)) ? String(fee) : null,
    lastUsage: time(input.date_last_use_ts), validUntil: time(input.validity),
    services: Object.fromEntries(['voice','sms','gprs','voicemail','call_waiting'].map(k=>[k,
      ['on','off'].includes(input.services?.[k]) ? input.services[k] : null])) };
}

export const labels = {
  nickname:'备注 / Nickname',title:'名称 / Title',id:'线路编号 / Line ID',msisdn:'MSISDN',
  assigned_at:'分配时间 / Assigned',first_use:'首次使用 / First use (UTC+8)',guaranteed:'保障日期 / Guaranteed (UTC+8)',
  last_seen_country:'最近国家 / Last country',last_mcc:'最近网络 / MCC',provider:'供应商 / Provider',
  type:'类型 / Type',profile_type:'配置类型 / Profile type',service_id:'服务编号 / Service ID',
  package:'当前套餐 / Package',in_service:'服务状态 / In service',autoRenew:'自动续费 / Auto renew',
  voice:'语音 / Voice',sms:'短信 / SMS',gprs:'数据 / Data',voicemail:'语音信箱 / Voicemail',call_waiting:'呼叫等待 / Call waiting',
  controls_available:'可管理服务 / Controls',controls_at:'可管理时间 / Available at',
  qr_replacement_fee_eur:'换码费 / EUR',qr_replacement_fee:'换码报价 / Fee',qr_replacement_price_tier:'换码计费档 / Tier',
  qr_replacement_pricing_year:'计费年份 / Year',qr_replacement_number_this_year:'本年换码序号 / Replacement #',
  qr_replacement_successful_count_this_year:'本年换码次数 / Replacements',
  qr_replacement_last_replaced_at:'上次换码 / Last replacement',qr_replacement_days_since_last:'上次换码距今 / Days',
  qr_replacement_request:'换码申请 / Request',badge_id:'标识 / Badge ID',icon_index:'图标 / Icon',
};

export function profileVault(settings) {
  const root = Buffer.from(settings?.SETTINGS_ENCRYPTION_KEY || '', 'base64');
  const key = root.length === 32 && hkdfSync('sha256',root,'lumen','gg-delivery-v1',32);
  return {
    ready: !!key,
    seal(item, aad) {
      if (!key) throw fault(503,'Storage unavailable');
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm',key,iv);
      cipher.setAAD(Buffer.from(aad));
      const bytes = Buffer.concat([cipher.update(JSON.stringify(item)),cipher.final()]);
      return Buffer.concat([iv,cipher.getAuthTag(),bytes]);
    },
    open(data,aad) {
      const bytes = Buffer.from(data);
      const cipher = createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
      cipher.setAAD(Buffer.from(aad));
      cipher.setAuthTag(bytes.subarray(12,28));
      return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString());
    },
  };
}

function chunk(name,bytes) {
  const data = Buffer.concat([Buffer.from(name),bytes]);
  const result = Buffer.alloc(data.length+8);
  result.writeUInt32BE(bytes.length);
  data.copy(result,4);
  result.writeUInt32BE(crc32(data),result.length-4);
  return result;
}

// Generate in the application process. The LPA must never go to a QR image host.
export function qrPng(lpa) {
  if (!lpa) return null;
  const code = qrcode(0,'M');
  code.addData(lpa);
  code.make();
  const n = code.getModuleCount(), scale = 6, side = (n+8)*scale;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side);
  header.writeUInt32BE(side,4);
  header[8] = 8;
  const rows = Buffer.alloc((side+1)*side,255);
  for (let i=0;i<side;i++) rows[i*(side+1)]=0;
  for (let y=0;y<n;y++) for (let x=0;x<n;x++) if (code.isDark(y,x)) {
    for (let i=0;i<scale;i++) {
      const offset=((y+4)*scale+i)*(side+1)+(x+4)*scale+1;
      rows.fill(0,offset,offset+scale);
    }
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
}

export async function ggWorkbook(items) {
  const images = [];
  const columns = Object.keys(labels);
  for (const item of items) {
    images.push(qrPng(item.lpa));
    if (images.length % 5 === 0) await new Promise(resolve => setImmediate(resolve));
  }
  return makeQrWorkbook({
    images, pixels: 144,
    cols: ['安装二维码 / QR','手机号 / Number','ICCID','LPA','话费 / EUR','上次使用 / Last use (UTC+8)',
      '有效期 / Valid until (UTC+8)','PIN','PUK','PIN2','PUK2','状态 / Status','订单号 / Order',...Object.values(labels)],
    widths: [25,24,26,68,16,29,28,12,16,12,16,16,44,...columns.map(k=>Math.max(20,labels[k].length+10))],
    entries: items.map(i=>['','+'+i.number,i.iccid,i.lpa,i.balance==null?'':Number(i.balance),
      stamp(i.lastUsage),stamp(i.validUntil),i.pin,i.puk,i.pin2,i.puk2,i.status,i.order||'',...columns.map(k=>i.services?.[k] ?? i.info?.[k] ?? '')]),
  });
}
