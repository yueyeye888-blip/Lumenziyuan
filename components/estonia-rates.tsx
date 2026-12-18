"use client";

import type { NumberSearch } from "./esim-navigation";
import { useEffect, useMemo, useState } from "react";

type Translate = (cn:string,en:string)=>string;
type Price = number | null;
type Tariff = {out:Price;in:Price;sms:Price;data:Price;networks:string;receive:boolean};
type Network = Tariff & {country:string;plmn:string;carrier:string;operator:string};
type Destination = Tariff & {code:string;name:string;search:string;best:string;lines:Network[]};
type Rates = {at:number;stale:boolean;products:{id:number;rows:Network[]}[]};
type SortKey = "name"|"out"|"in"|"sms"|"data";
const types = ["Type-G","Global Plus","Type-A"];
const enNames=new Intl.DisplayNames(["en"],{type:"region"});
const zhNames=new Intl.DisplayNames(["zh-CN"],{type:"region"});
const regionName=(code:string,zh:boolean)=>(zh?zhNames:enNames).of(code)||code;
const fold=(s:string)=>s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"");
function destinations(rows:Network[],zh:boolean):Destination[] {
  const groups = new Map<string,Network[]>();
  for (const row of rows) {
    // The provider lists Caribbean Netherlands with its former AN code.
    const key=row.country==="AN"?"BQ":row.country;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(row);
  }
  return Array.from(groups,([code,lines])=>{
    const min=(key:Exclude<SortKey,"name">)=>lines.reduce<Price>((a,r)=>{
      const b=r[key];
      return b===null || (a!==null && a<b) ? a : b;
    },null);
    const data=min("data");
    const best=data!==null && lines.some(r=>r.data!==null && r.data>data) ?
      lines.find(r=>r.data===data)?.carrier || "" : "";
    const search=fold([code,regionName(code,true),regionName(code,false),...lines.flatMap(r=>[r.country,r.carrier,r.operator,r.plmn])].join(" "));
    return {code,name:regionName(code,zh),lines,search,best,
      networks:[...new Set(lines.flatMap(r=>r.networks.split("")))].sort().join(""),
      data,out:min("out"),in:min("in"),sms:min("sms"),receive:lines.some(r=>r.receive)};
  });
}
function flag(code:string) {
  return String.fromCodePoint(...Array.from(code,c=>127397+c.charCodeAt(0)));
}
function Bands({value}:{value:string}) {
  return <span className="gg-bands">{[...value].map(n=><i key={n}>{n}G</i>)}</span>;
}
function cost(n:Price,kind:Exclude<SortKey,"name">) {
  if(n===null) return "—";
  if(kind==="data") return n<0.1 ? "€"+(n*1000).toFixed(1)+"/GB" : "€"+n.toFixed(4)+"/MB";
  return "€"+n.toFixed(2)+(kind==="sms"?"":"/min");
}
function level(row?:Destination) {
  if(!row) return 0;
  const voice=row.in!==null || row.out!==null;
  return row.data!==null ? voice?1:2 : voice?3:4;
}
async function rateRequest<R>(path:string):Promise<R> {
  const res=await fetch("/api/commerce/estonia/"+path,{signal:AbortSignal.timeout(15000),cache:"no-store"});
  if(!res.ok) throw Error("Unavailable");
  return res.json();
}
function WorldCoverage({t,rows,chosen,select}:{t:Translate;rows:Destination[];chosen:string;select:(code:string)=>void}) {
  const [world,setWorld]=useState<Record<string,string>>();
  const [failed,setFailed]=useState(false);
  const [attempt,retry]=useState(0);
  const [hover,hoverCountry]=useState("");
  useEffect(()=>{
    let active=true;
    setFailed(false);
    rateRequest<Record<string,string>>("map").then(r=>{if(active)setWorld(r);}).catch(()=>{if(active)setFailed(true);});
    return ()=>{active=false;};
  },[attempt]);
  const byCode=new Map(rows.map(r=>[r.code,r]));
  const labels=[t("暂无覆盖","No coverage"),t("流量、通话和短信","Data, voice & SMS"),t("流量和短信","Data & SMS"),t("通话和短信","Voice & SMS"),t("仅短信","SMS only")];
  const focus=hover||chosen;
  const region=(c:string)=>regionName(c,t("zh","en")==="zh");
  return <div className="gg-atlas">
    <div className="gg-legend">{labels.map((label,i)=><span key={i}><i className={"gg-zone-"+i}/>{label}</span>)}</div>
    {failed?<p role="alert">{t("地图加载失败，仍可使用下方表格。","Map unavailable. The table still works.")} <button type="button" onClick={()=>retry(n=>n+1)}>{t("重试","Retry")}</button></p>:
    !world?<p role="status">{t("正在载入地图…","Loading map…")}</p>:
    <svg viewBox="0 0 1200 496" role="group" aria-label={t("全球覆盖地图","Global coverage map")} onMouseLeave={()=>hoverCountry("")}>
      {Object.entries(world).map(([code,d])=>{
        const row=byCode.get(code);
        return <path key={code} data-country={code} d={d} className={"gg-zone-"+level(row)+(code===focus?" is-active":"")}
          onMouseEnter={()=>hoverCountry(code)} onClick={()=>{if(row)select(code);}}>
          <title>{region(code)+" · "+labels[level(row)]}</title>
        </path>;
      })}
    </svg>}
    <div className="gg-title">
      <b>{focus?region(focus)+" · "+labels[level(byCode.get(focus))]:t("选择有覆盖的地区，查看下方资费。","Choose a covered destination to see its rates below.")}</b>
      <small>{t("示意图","Map")} · Natural Earth</small>
    </div>
  </div>;
}

export function EstoniaRates({t,map,search}:{t:Translate;map:boolean;search:NumberSearch}) {
  const [rates,setRates]=useState<Rates>();
  const [failed,setFailed]=useState(false);
  const [attempt,retry]=useState(0);
  const [index,setIndex]=useState(0);
  const {value:query,set:setQuery}=search;
  const [band,setBand]=useState("");
  const [service,setService]=useState("");
  const [expanded,expand]=useState("");
  const [key,setKey]=useState<SortKey>("name");
  const [asc,setAsc]=useState(true);
  const zh=t("zh","en")==="zh";
  useEffect(()=>{
    let active=true;
    setFailed(false);
    rateRequest<Rates>("rates").then(r=>{if(active)setRates(r);}).catch(()=>{if(active)setFailed(true);});
    return ()=>{active=false;};
  },[attempt]);
  const rows=useMemo(()=>destinations(rates?.products[index]?.rows||[],zh),[rates,index,zh]);
  const q=fold(query.trim());
  const shown=rows.filter(r=>(!q||r.search.includes(q)) && r.networks.includes(band) &&
    (!service || (service==="data"?r.data!==null:service==="voice"?r.out!==null||r.in!==null:r.sms!==null)));
  const compare=new Intl.Collator(zh?"zh-CN":"en");
  shown.sort((a,b)=>{
    const byName=compare.compare(a.name,b.name);
    if(key==="name") return asc?byName:-byName;
    const x=a[key],y=b[key];
    if(x===null || y===null) return x===y?byName:x===null?1:-1;
    return (asc?x-y:y-x) || byName;
  });
  const reset=()=>{setQuery("");setService("");setBand("");expand("");setAsc(true);setKey("name");};
  const select=(i:number)=>{setIndex(i);expand("");};
  const names={name:t("国家 / 地区","Country / region"),out:t("拨打电话","Outgoing call"),in:t("接听电话","Incoming call"),sms:t("发送短信","Outgoing SMS"),data:t("流量","Data")};
  const numeric=["out","in","sms","data"] as const;
  const columns=["name",...numeric] as const;
  const sort=(c:SortKey)=>{setKey(c);setAsc(c!==key || !asc);};
  function values(row:Tariff,best="") {
    return numeric.map(c=><span key={c} className="gg-rate-value"><small>{names[c]}</small>
      <b>{cost(row[c],c)}</b>{c==="data" && best && <em>{best}</em>}</span>);
  }
  if(!rates) return failed?<p role="alert">{t("暂时无法加载资费。","Rates unavailable.")} <button type="button" onClick={()=>retry(n=>n+1)}>{t("重新加载","Retry")}</button></p>:
    <p role="status">{t("正在加载资费…","Loading rates…")}</p>;
  return <div className="gg-rates">
    <div className="gg-title gg-rate-types">
      <div className="gg-choice" role="group" aria-label={t("线路类型","Line type")}>{types.map((n,i)=>
        <button key={n} type="button" aria-pressed={index===i} onClick={()=>select(i)}>{n}</button>)}</div>
      <div className="gg-metrics"><span><b>{rows.length}</b> {t("个国家 / 地区","destinations")}</span><span><b>{rows.filter(r=>r.data!==null).length}</b> {t("个可用流量","with data")}</span></div>
    </div>
    {index===2 && <p className="gg-advisory">{t("Type-A 已停售，资费仅供已购用户查询。","Type-A is discontinued. Rates remain available for existing lines.")} <button type="button" className="gg-link" onClick={()=>select(0)}>{t("查看 Type-G","View Type-G")}</button></p>}
    <div className="gg-rate-search">
      <label><svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/></svg>
        <input type="search" value={query} aria-label={names.name} placeholder={t("国家、地区、运营商或 PLMN","Country, carrier or PLMN")} onChange={e=>{setQuery(e.target.value);expand("");}}/></label>
      <select value={service} aria-label={t("服务","Service")} onChange={e=>setService(e.target.value)}>
        <option value="">{t("全部服务","All services")}</option><option value="voice">{t("通话","Voice")}</option>
        <option value="sms">{names.sms}</option><option value="data">{names.data}</option>
      </select>
      <select value={band} aria-label={t("网络","Network")} onChange={e=>setBand(e.target.value)}>
        <option value="">{t("全部网络","All networks")}</option>{["2","3","4","5"].map(n=><option key={n} value={n}>{n}G</option>)}
      </select>
      <button type="button" onClick={reset}>{t("重置","Reset")}</button>
    </div>
    {map && <WorldCoverage rows={rows} t={t} chosen={expanded} select={code=>{
      reset();expand(code);setQuery(regionName(code,zh));
      requestAnimationFrame(()=>document.getElementById("gg-country-"+code)?.scrollIntoView({block:"nearest"}));
    }}/>}
    <div className="gg-title gg-rate-meta">
      <strong>{t("全球资费","Global rates")} <span>{shown.length} / {rows.length}</span></strong>
      <small>{rates.stale?t("上次核验数据","Cached rates"):t("数据更新","Updated")} · {new Date(rates.at).toISOString().slice(0,16).replace("T"," ")} UTC</small>
    </div>
    <small className="gg-units">{t("通话按分钟、短信按条计费。流量显示当地最低单价，点击地区查看各运营商。— 表示不可用或未报价。","Calls per minute, SMS per message. Select a destination for carrier rates. Data shows the lowest rate. — means unavailable or unquoted.")}</small>
    <div className="gg-sort-mobile"><select aria-label={t("排序","Sort by")} value={key} onChange={e=>sort(e.target.value as SortKey)}>{columns.map(c=><option key={c} value={c}>{names[c]}</option>)}</select>
      <button type="button" onClick={()=>setAsc(!asc)}>{asc?t("升序 ↑","Ascending ↑"):t("降序 ↓","Descending ↓")}</button></div>
    <div className="gg-rate-head">{columns.map(c=><button key={c} type="button" aria-pressed={key===c} onClick={()=>sort(c)}>{names[c]} <span>{key===c?asc?"↑":"↓":"↕"}</span></button>)}</div>
    {!shown.length && <p role="status">{t("未找到符合条件的地区。请尝试其他关键词或重置筛选。","No matches. Try another search or reset the filters.")}</p>}
    {shown.map(row=><div key={row.code} id={"gg-country-"+row.code} className="gg-destination" data-region={row.code}>
      <button className="gg-rate-row" type="button" aria-expanded={expanded===row.code} onClick={()=>expand(expanded===row.code?"":row.code)}>
        <span className="gg-country"><span className="gg-chevron" aria-hidden="true">›</span><span className="gg-emoji" aria-hidden="true">{flag(row.code)}</span>
          <span><strong>{row.name}</strong><Bands value={row.networks}/></span></span>
        {values(row,row.best)}
      </button>
      {expanded===row.code && <div className="gg-carriers">
        {row.lines.map((net,i)=><div key={net.plmn+"-"+i} className="gg-rate-row">
          <div><strong>{net.carrier||net.operator}</strong> <Bands value={net.networks}/>
            <small>PLMN {net.plmn} · {net.receive?t("可接收短信","Incoming SMS supported"):t("不支持接收短信","Incoming SMS unavailable")}</small>
            {net.operator!==net.carrier && <small>{net.operator}</small>}
          </div>
          {values(net)}
        </div>)}
      </div>}
    </div>)}
    <small className="gg-attribution">eSIM.GG · {t("按量资费以欧元计，实际扣费取决于所连网络。","Pay-as-you-go rates in EUR. Charges depend on the network used.")}</small>
  </div>;
}
