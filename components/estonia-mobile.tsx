"use client";

import { useEffect, useRef, useState } from "react";
import type { NumberSearch } from "./esim-navigation";
import { EstoniaRates } from "./estonia-rates";

type T = (cn: string, en: string) => string;
type Row = {
  id: string; number: string; iccid: string; status: string; balance: string | null;
  lastUsage: string | null; validUntil: string | null; order?: string; purchasedAt?: string | number | null;
  nickname?: string | null; lastCountry?: string | null; reserved?: boolean;
  state?: "listed" | "private" | "sold" | "blocked";
};
type Profile = Row & { info?:Record<string,string|null>; lpa: string; pin: string; puk: string; pin2: string; puk2: string; services: Record<string,string | null> };
type Details = { canRecharge?:boolean; labels?:Record<string,string>; history?:Recharge[]; line: Profile; live: boolean; qr: string | null };
type Market = {
  direct:boolean; isAdmin: boolean; manager: boolean; available: number; enabled: boolean; onDemand: boolean;
  balanceRaw: number; unitRaw: number; pending?: string; mine: Row[];
};
type Inventory = { botReady:boolean; direct:boolean; stale:boolean; at: number; listed: number; items: Row[]; balance: number | null; pending: {id:string;at:number}[] };
type Order = { id: string; pending?: boolean; items: Row[] };
const url = "/api/commerce/estonia/";
const money = (raw: number) => String(Number((raw / 10000).toFixed(4))) + " U";
const euro = (amount: string | number | null) => amount == null ? "—" : "€" + Number(amount);
const clock = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Singapore", dateStyle: "short", timeStyle: "short" });
const stamp = (date: string | number | null) => date ? clock.format(new Date(date)) : "—";
function useCopy(): T {
  const [zh,setZh] = useState(false);
  useEffect(() => {
    const update = () => setZh(document.documentElement.lang.startsWith("zh"));
    update();
    window.addEventListener("lumen:locale-change",update);
    return () => window.removeEventListener("lumen:locale-change",update);
  },[]);
  return (cn,en) => zh ? cn : en;
}
async function read(path: string, data?: object) {
  const res = await fetch(url + path, {
    cache: "no-store", signal: AbortSignal.timeout(60_000),
    ...(data && { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(data) }),
  });
  if (!res.ok) throw Error((await res.json().catch(()=>null) as {error?:string} | null)?.error || "Unavailable");
  return res;
}
async function api<R>(path: string,data?: object): Promise<R> {
  return (await read(path,data)).json();
}
function errorText(e: unknown,t: T) {
  const messages: Record<string,string> = {
    "Insufficient balance": "余额不足，请先充值。", "Price changed":"价格有变化，请重新确认。",
    "Provider declined":"供应商未受理，已释放预留余额。", "No standard number":"暂时没有可开的普通号码。",
    "Stock changed":"库存有变化，请刷新后重新确认。", "Export busy":"正在处理其他导出，请稍后重试。",
    "Pending activation":"已有订单正在确认，请在我的购买中查看。",
    "Please retry shortly":"开卡请求较多，请稍后重试。", "Sales unavailable":"当前暂停售卖。",
  };
  const code = e instanceof Error ? e.message : "";
  return messages[code] ? t(messages[code],code) :
    t("暂时无法完成，请刷新记录核对订单后再试。","Unable to complete. Refresh your orders before retrying.");
}

function Guide({ t }: {t:T}) {
  const sections = [
    [t("购买前","Before you buy"),[
      [t("这张卡能做什么？","What does this line include?"),
        t("这是爱沙尼亚 +372 预付费手机号，支持的通话、短信和数据服务取决于所在地。无固定月费，用量从卡内欧元话费扣除。与纯流量 eSIM 的安装、漫游和有效期规则不同。",
          "A prepaid Estonian mobile number. Voice, texts and data depend on the destination. Usage draws from the line’s EUR credit with no monthly fee. Data-only eSIMs have separate rules.")],
      [t("如何确认设备和地区可用？","Will it work on my device?"),
        t("先确认手机支持 eSIM、无运营商锁，再查看「覆盖地图」和「覆盖及资费」。出行前按目的地确认通话、短信、数据分别是否可用。使用实体转接卡前也要确认管理应用兼容。",
          "Check eSIM support and carrier lock, then check each service in your destination on the coverage and rates pages. For a physical adapter, check the card and its management app too.")],
      [t("账户余额和卡内话费怎么区分？","Which balance am I using?"),
        t("本站 U 余额用于购买。每个号码的欧元余额用于通信，卡与卡之间独立。开卡费和话费分开计算，普通号码本身免选号费也需要开卡成本。需要充话费时请提供订单号联系本站支持。",
          "Your U balance pays for orders. Each line has separate EUR credit for service. A standard number can still have setup and airtime costs. Contact site support with your order ID for airtime.")],
    ]],
    [t("安装与换机","Installation & transfer"),[
      [t("如何扫码安装？","How do I install it?"),
        t("连接稳定的 Wi-Fi。在「eSIM 管理 → 爱沙尼亚手机号」查看详情，用另一块屏幕显示二维码。iPhone 打开「设置 → 蜂窝网络 → 添加 eSIM」，安卓在 SIM 卡管理中添加 eSIM。无法扫码时，可在手动输入页面使用下方的 SM-DP+ 和激活码。安装后启用线路。",
          "Connect to Wi-Fi. Open eSIM Management → Estonian Mobile Numbers on another screen. On iPhone use Settings → Cellular → Add eSIM. On Android use the SIM manager. Scan the QR or enter the SM-DP+ and activation code from Details, then switch on the line.")],
      [t("换机前一定要做什么？","How do I move to a new phone?"),
        t("旧机保持联网，先确认能发送删除通知。用系统 eSIM 设置或原 LPA 管理应用移除，切勿使用 STK / SIM 工具包删除。确认释放后等约 10 分钟，再在新设备扫码。如果不确定，请先联系支持，避免锁卡。",
          "Keep the old device online. Use native eSIM settings or the original LPA app to remove the profile and confirm deletion was reported. Avoid STK / SIM Toolkit deletion. Wait about 10 minutes before scanning on the new device. Ask support first if unsure.")],
      [t("显示二维码已使用或 MatchingID refused？","QR already used or MatchingID refused?"),
        t("检查旧手机或转接卡是否仍绑定。如旧设备已丢失或释放失败，请联系支持核对是否要付费补码。换码后旧二维码失效。重新导出 Excel 不会重置安装次数。",
          "Check the old device or adapter for a bound profile. A lost device or failed release may require a paid replacement through support. Replacement invalidates the previous QR. Exporting again cannot reset it.")],
    ]],
    [t("网络与短信","Network & messaging"),[
      [t("无信号或无法上网？","No signal or data?"),
        t("检查当地覆盖和话费，打开线路和数据漫游，选择这张卡上网。切换飞行模式或重启后，手动选择当地合作网络并等几分钟。有信号但没数据时，APN 试用 send.ee 或 internet，用户名和密码留空，以该线路说明为准。",
          "Check coverage and airtime. Enable the line and data roaming, then select it for data. Toggle airplane mode or restart. Try manual network selection and wait a few minutes. If connected without data, try APN send.ee or internet with blank credentials unless instructed otherwise.")],
      [t("在中国可以改用中国移动吗？","Can I use China Mobile in China?"),
        t("部分 39989 线路可由管理员在上游管理页开启额外网络，切换至 Global Plus 40971。切换前不能有生效中的流量包，双向切换都会使已购流量包失效。先向支持确认线路资格、套餐损失和最新单价。",
          "Eligible 39989 lines can switch to Global Plus 40971 through provider management. Switching requires no active data package and invalidates purchased packages in either direction. Ask support to confirm eligibility, package impact and current rates first.")],
      [t("新卡暂时不能收发短信？","When will SMS work?"),
        t("从首次连接移动网络算起，短信常需约 24 小时开通，可能要两个工作日。先测试普通短信。超过 24 小时仍无服务可联系支持。第三方决定是否发送验证码，不能保证任何平台的验证码送达。",
          "SMS typically needs 24 hours from the first network connection and can take two working days. Test ordinary messages first. Contact support if still unavailable after 24 hours. Verification messages depend on the sending platform.")],
      [t("为什么有未主动发送的短信费用？","Unexpected SMS charges?"),
        t("有些手机会为系统服务自动发送激活短信，按外发短信计费。安装前可关闭相关系统功能，或联系管理员核对能否禁用外发短信。禁用后部分系统功能可能无法激活。",
          "Some devices send chargeable service activation texts automatically. Disable those features before installation or ask support about restricting outgoing SMS. This can prevent service activation.")],
    ]],
    [t("保号与售后","Validity & support"),[
      [t("怎样避免号码被回收？","How do I retain my number?"),
        t("定期查看号码详情中的有效期。符合条件的通话、短信、数据使用或充值会重新计算 365 天活跃期。长期无有效活动可能被回收，请在到期前使用并确认有效期已更新。",
          "Check validity in line details. Qualifying calls, texts, data use or an airtime top-up restart the 365-day activity period. Use the line before expiry and check that validity advances to avoid losing it.")],
      [t("按需开卡如何交付？","What happens after payment?"),
        t("按需开卡每笔订单开一个新号码，含 1 欧元话费。开卡期间暂时预留余额，明确失败会释放。结果未确认时请勿重复购买。在「我的购买」查看进度，开通后到「eSIM 管理」查看号码和安装码。",
          "On-demand orders include one new standard number with €1 airtime. Funds are held until confirmation and released on rejection. Check My Purchases for status and eSIM Management for the number and installation code.")],
      [t("遇到问题如何处理？","What should I send support?"),
        t("联系本站支持并提供订单号、号码尾号、设备、所在地区和网络、发生时间及已遮挡敏感资料的截图。换机请说明旧卡移除方式。不要发送完整二维码、激活码、PIN 或 PUK。",
          "Give site support the order ID, last digits, device, country, network, time and a redacted screenshot. Include how you removed the old profile. Never share the QR, activation code, PIN or PUK.")],
      [t("什么情况下可以申请退款？","Can I request a refund?"),
        t("未交付、错发、重复扣款或在承诺覆盖区域无法使用时，请尽早联系本站核查。上游按下载、安装、使用和故障情况审核。已使用、设备不兼容或仅收不到第三方验证码可能无法退款。不要自行删卡。",
          "Report missing or incorrect orders, duplicate charges or coverage issues promptly. Review depends on download, activation, usage and fault history. Usage, device incompatibility or missed third-party codes may limit refunds. Keep the profile while support investigates.")],
    ]],
  ] as const;
  return <section className="gg-panel gg-guide" id="gg-guide">
    <div className="gg-title"><h2>{t("使用指南与常见问题","Setup & FAQs")}</h2><span>eSIM.GG</span></div>
    <div className="gg-guide-grid">{sections.map(([title,questions])=><div key={title}>
      <h3>{title}</h3>
      {questions.map(([q,a])=><details key={q}><summary>{q}</summary><p>{a}</p></details>)}
    </div>)}</div>
    <div className="gg-policy">
      <details><summary>{t("支持政策","Support policy")}</summary>
        <p>{t("通过站内工单提交问题。客服会先核对订单、付款、线路归属与安装状态，再根据故障检查网络选择、漫游、余额和旧设备解绑情况。请保留原有配置，确认处理方式后再换机。运营商停网、设备限制和第三方平台的短信验证由相应服务方控制。",
          "Open a ticket here. Support checks ownership, payment and installation first, then reviews roaming, network selection, credit or device release. Keep your profile until advised. Carrier outages, hardware restrictions and third-party SMS delivery are outside the site's control.")}</p>
      </details>
      <details><summary>{t("退款规则","Refund policy")}</summary>
        <p>{t("已付款却未交付、错发、重复扣款或承诺覆盖地点确认无法使用时，可提交工单复核。已扫码、下载、转移、使用过的号码或话费，因设备或转接卡不兼容、外部验证码限制等产生的请求，可能无法获批。若运营商更改条款或停服，请联系本站核实余款和可退项目。退款须经核查。",
          "Ask for review if delivery fails, the wrong line arrives, a charge is duplicated or advertised coverage is unusable. Scanning, downloading, transferring or using a profile can limit eligibility, as can incompatible equipment and third-party verification issues. For changed terms or service closure, ask support to check unused credit and applicable refunds.")}</p>
      </details>
      <a href="/__host/support">{t("提交站内工单","Contact site support")}</a>
    </div>
  </section>;
}

function Code({label,value,t}:{label:string;value:string;t:T}) {
  const [copied,setCopied]=useState(false);
  return <div className="gg-code"><small>{label}</small><code>{value || "—"}</code>
    {value && <button className="gg-link" type="button" onClick={async()=>{
      try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(()=>setCopied(false),1500); }
      catch { setCopied(false); }
    }}>{copied?t("已复制","Copied"):t("复制","Copy")}</button>}</div>;
}

type Recharge = {
  id:string; state:string; reason?:string; amount:string; before:number|null; after:number|null;
  charged:number|null; vat:number|null; channel:string; created:number;
};
function Airtime({data,t,updated}:{data:Details;t:T;updated:()=>void}) {
  const [amount,setAmount]=useState("1.00");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [result,setResult]=useState<Recharge>();
  const request=useRef<{amount:string;requestId:string} | null>(null);
  const busyRef=useRef(false);
  const states:Record<string,string>={
    credited:t("充值成功","Recharged"),observed:t("检测到余额增加","Balance increased"),
    sending:t("充值中","Processing"),checking:t("核对中","Checking"),review:t("待核对，请勿重复充值","Unconfirmed · Do not repeat"),
    failed:t("充值未完成","Unsuccessful"),skipped:t("未充值","Skipped"),
  };
  const reasons:Record<string,string>={
    pending_credit:t("上游已受理，话费到账待核对。请勿重复充值。","Accepted by the provider. Awaiting balance verification. Do not pay again."),
    preflight:t("未能核对线路或上游钱包，未发起充值。","Could not verify the line or wallet. No payment was sent."),
    wallet:t("上游钱包余额不足。","Insufficient provider funds."),positive:t("号码已有话费。","The line already has credit."),
    declined:t("供应商未受理这笔充值。","The provider declined this request."),
    line_changed:t("线路信息已变更，请同步后核对。","Line changed. Sync and check the details."),
  };
  const history=data.history||[];
  const pending=[...history,...(result?[result]:[])].some(row=>["checking","sending","review"].includes(row.state));
  const valid=/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/.test(amount) && Number(amount)>0;
  async function pay() {
    if(!data.canRecharge || !valid || busyRef.current || pending) return;
    const eur=Number(amount).toFixed(2);
    if(!window.confirm(t(`从 eSIM.GG 钱包为 +${data.line.number} 充值 €${eur}？这将实际扣款。`,
      `Charge the eSIM.GG wallet €${eur} to top up +${data.line.number}? This is a real payment.`))) return;
    busyRef.current=true;setBusy(true);setError("");setResult(undefined);
    try {
      if(!request.current || request.current.amount!==eur) request.current={amount:eur,requestId:crypto.randomUUID()};
      const response=await api<Recharge>("airtime",{id:data.line.id,...request.current});
      setResult(response);
      request.current=null;
    } catch(e) {
      setError(e instanceof Error && ["Recently recharged","Airtime already in progress"].includes(e.message)
        ? t("此号码刚充值或已有待核对订单，请先查看记录。","A recent or pending payment exists. Check the history first.")
        : t("结果尚未确认，请核对上游钱包和充值记录，勿重复扣款。","Result unknown. Check the provider wallet and history before retrying."));
    } finally {busyRef.current=false;setBusy(false);updated();}
  }
  return <div className="gg-airtime">
    <div className="gg-title"><h3>{t("号码续费","Top up airtime")}</h3><span>eSIM.GG · EUR</span></div>
    <div className="gg-tools">
      <label>{t("充值金额","Top-up amount")} (€) <input aria-label={t("欧元金额","EUR amount")} type="text" inputMode="decimal" value={amount}
        disabled={busy} onChange={e=>setAmount(e.target.value.trim())} maxLength={11}/></label>
      <button type="button" className="gg-primary" disabled={busy || !data.canRecharge || pending || !valid}
        onClick={()=>void pay()}>{busy?t("核对中…","Checking…"):t("确认续费","Top up")}</button>
      <button type="button" disabled={busy} onClick={updated}>{t("核对余额","Refresh balance")}</button>
    </div>
    <small>{t("从上游钱包支付，不会从用户账户扣款。","Paid from the provider wallet. The customer’s balance is unchanged.")}</small>
    {!data.canRecharge && <p role="alert">{t("暂时无法核实实时线路信息。","Live verification unavailable.")}</p>}
    {error && <p role="alert">{error}</p>}
    {result && <p role="status">{states[result.state]} · €{result.amount} · {euro(result.before)} → {euro(result.after)} {reasons[result.reason||""]}</p>}
    {history.length>0 && <details open={pending}><summary>{t("近期充值记录","Recent top-ups")} · {history.length}</summary>
      {history.map(r=><div className="gg-log" key={r.id}>
        <b>{states[r.state]} · €{r.amount}</b> {stamp(r.created)} (UTC+8) · {r.channel==="telegram"?"Telegram":"Web"}
        <small>{euro(r.before)} → {euro(r.after)} · {t("支付","Paid")} {euro(r.charged)} · VAT {euro(r.vat)} {reasons[r.reason||""]}</small>
        <small>{r.id}</small>
      </div>)}
    </details>}
  </div>;
}

function MoreInfo({data,t}:{data:Details;t:T}) {
  const info={...data.line.info,...data.line.services};
  return <details className="gg-more"><summary>{t("完整线路信息","Full line information")}</summary>
    <dl><div><dt>{t("线路状态","Line status")}</dt><dd>{data.line.status}</dd></div>
      {Object.entries(data.labels||{}).map(([key,title])=>{
        const parts=title.split(" / ");
        return <div key={key}><dt>{t(parts[0],parts[1]||parts[0])}</dt><dd>{info[key]||"—"}</dd></div>;
      })}</dl>
  </details>;
}

function LineInfo({id,t,close,reload}:{id:string;t:T;close:()=>void;reload?:()=>void}) {
  const [revision,setRevision]=useState(0);
  const [data,setData]=useState<Details>();
  const [error,setError]=useState(false);
  useEffect(()=>{
    let active=true;
    api<Details>("detail",{id}).then(d=>{if(active)setData(d);}).catch(()=>{if(active)setError(true);});
    return ()=>{ active=false; };
  },[id,revision]);
  const line=data?.line;
  const [,server,code]=line?.lpa.split("$") || [];
  return <section className="gg-info">
    <div className="gg-title"><h3>{line?"+"+line.number:t("号码详情","Line details")}</h3>
      <button type="button" onClick={close}>{t("收起","Hide")}</button></div>
    {data?.canRecharge!==undefined && <Airtime data={data} t={t} updated={()=>{setRevision(n=>n+1);reload?.();}}/>}
    {!line ? <p role="status">{error?t("读取失败，请重试。","Unable to load. Please retry."):t("读取中…","Loading…")}</p> :
      <div className="gg-profile">
        <div>{data?.qr?<><img width="195" height="195" alt={t("安装二维码","Installation QR")} src={data.qr}/>
          <a download={"eSIM-"+line.number.slice(-4)+".png"} href={data.qr}>{t("保存二维码","Download QR")}</a></>:t("缺少安装码","QR unavailable")}</div>
        <div>
          <p>{data.live?t("已同步","Live") :t("上次同步数据","Saved details")} · {euro(line.balance)} · {t("有效期至","Valid until")} {stamp(line.validUntil)} (UTC+8)</p>
          <Code label="ICCID" value={line.iccid} t={t}/>
          <Code label="SM-DP+" value={server} t={t}/>
          <Code label={t("激活码","Activation code")} value={code} t={t}/>
          <details><summary>{t("完整安装串及 PIN / PUK","Full LPA, PIN & PUK")}</summary>
            {(["lpa","pin","puk","pin2","puk2"] as const).map(k=><Code key={k} label={k.toUpperCase()} value={line[k]} t={t}/>)}
          </details>
          <p>{t("上次使用","Last use")} {stamp(line.lastUsage)} (UTC+8)</p>
          <div className="gg-chips">{Object.entries(line.services).map(([name,value])=>value &&
            <span key={name}>{name.toUpperCase()} · {value==="on"?t("开","On"):t("关","Off")}</span>)}</div>
          {data.labels && <MoreInfo data={data} t={t}/>}
          <small>{t("仅供本人安装。换机请先查看指南，切勿通过 STK 删除。","Keep these codes private. Check the transfer guide before changing devices and avoid STK deletion.")}</small>
        </div>
      </div>}
  </section>;
}
function lineStatus(value:string,t:T) {
  const names:Record<string,string>={active:t("可用","Active"),inactive:t("未启用","Inactive"),suspended:t("已暂停","Suspended"),
    expired:t("已过期","Expired"),pending:t("待开通","Pending"),blocked:t("已停用","Blocked")};
  return names[value?.toLowerCase()] || value || "—";
}
const purchaseClock=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Singapore",dateStyle:"short",timeStyle:"medium"});
function PurchaseTime({value}:{value:Row["purchasedAt"]}) {
  if(!value) return <>—</>;
  const iso=typeof value==="number"?new Date(value).toISOString():value;
  const display=typeof value==="number"?purchaseClock.format(new Date(value)):iso.replace("T"," ").slice(0,19);
  const utc=typeof value==="string" && value.endsWith("Z");
  return <time dateTime={iso}>{display.slice(0,10)}<small>{display.slice(11)}{utc?" UTC":""}</small></time>;
}
function LineTable({items,t,search,manager=false,reload,compact=false,direct=false}:{items:Row[];search?:NumberSearch;direct?:boolean;t:T;manager?:boolean;reload?:()=>void;compact?:boolean}) {
  const [localQuery,setLocalQuery]=useState("");
  const query=search?.value??localQuery;
  const setQuery=search?.set??setLocalQuery;
  const [state,setState]=useState("");
  const [status,setStatus]=useState("");
  const [page,setPage]=useState(0);
  const [chosen,setChosen]=useState<string[]>([]);
  const [detail,setDetail]=useState(compact && items.length===1 ? items[0].id : "");
  const [working,setWorking]=useState(false);
  const [error,setError]=useState("");
  useEffect(()=>{setPage(0);setChosen([]);},[query]);
  const box=useRef<HTMLDivElement>(null);
  const states = {listed:t("可售","For sale"),sold:t("已售","Sold"),private:t("自用","Private"),blocked:t("待核查","Review")};
  const inventory=!!items[0]?.state;
  const purchaseLabel=t("购买时间","Purchased");
  const purchaseBasis=inventory?t("上游分配时间","Provider assignment"):"UTC+8";
  const matched=items.filter(i=>(!status || i.status===status) && (!state || state===i.state || (state==="reserved" && i.reserved) ||
    (state==="empty" && i.balance!=null && Number(i.balance)<=0)) && [i.number,i.iccid,i.order,i.nickname,i.lastCountry].some(v=>v?.toLowerCase().includes(query.trim().replace(/^\+/,"").toLowerCase())));
  const size=12;
  const current=Math.min(page,Math.max(0,Math.ceil(matched.length/size)-1));
  const rows=matched.slice(current*size,(current+1)*size);
  const checked=new Set(chosen);
  const selected=matched.filter(row=>checked.has(row.id));
  const ids=selected.map(row=>row.id);
  const all=!!rows.length && rows.every(item=>ids.includes(item.id));
  async function download(lines:string[]) {
    setWorking(true);setError("");
    try {
      const response=await read("export",{ids:lines});
      const anchor=document.createElement("a");
      anchor.href=URL.createObjectURL(await response.blob());
      anchor.download="Estonia-eSIM-"+lines.length+".xlsx";
      anchor.click();
      setTimeout(()=>URL.revokeObjectURL(anchor.href),30000);
    } catch(e){setError(errorText(e,t));}
    finally {setWorking(false);}
  }
  async function change(listed:boolean) {
    if (!window.confirm(listed?t(`确认这 ${ids.length} 条线路可安装并按 10 U 标准价上架？`,`Confirm ${ids.length} lines are installable and list at 10 U each?`):
      t(`将选中的 ${ids.length} 条下架？`,`Unlist ${ids.length} lines?`))) return;
    setWorking(true);setError("");
    try {await api("list",{ids,listed});setChosen([]);reload?.();}
    catch(e){setError(errorText(e,t));}
    finally{setWorking(false);}
  }
  return <div className="gg-list">
    <div className="gg-tools">
      {(!compact || items.length>1) && <input type="search" placeholder={t("搜索号码、备注、ICCID 或订单","Number, nickname, ICCID or order")} value={query}
        onChange={e=>setQuery(e.target.value)}/>}
      {!compact && <select value={status} aria-label={t("线路状态","Line status")} onChange={e=>{setPage(0);setStatus(e.target.value);setChosen([]);}}>
        <option value="">{t("全部线路","All lines")}</option>
        {[...new Set(items.map(r=>r.status))].filter(Boolean).map(v=><option key={v} value={v}>{lineStatus(v,t)}</option>)}
      </select>}
      {(!compact || inventory) && <select aria-label={t("库存状态","Stock status")} value={state} onChange={e=>{setPage(0);setState(e.target.value);setChosen([]);}}>
        <option value="">{inventory?t("全部归属","All allocations"):t("全部余额","All balances")}</option><option value="empty">{t("话费耗尽","No airtime")}</option>
        {direct && <option value="reserved">{t("保留自用","Reserved")}</option>}{inventory && Object.entries(states).filter(([k])=>!direct||k!=="listed").map(([k,v])=><option value={k} key={k}>{v}</option>)}</select>}
      {matched.length>1 && matched.length<=250 && <button type="button" onClick={()=>setChosen(ids.length===matched.length?[]:matched.map(r=>r.id))}>
        {ids.length===matched.length?t("清空","Clear"):t("全选结果","Select all")} · {matched.length}</button>}
      {manager && ids.length>0 && <>
        <button type="button" disabled={working || selected.some(i=>i.state!=="private")} onClick={()=>void change(true)}>{t("上架","List")}</button>
        <button type="button" disabled={working || selected.some(i=>i.state!=="listed")} onClick={()=>void change(false)}>{t("下架","Unlist")}</button></>}
      <button type="button" className="gg-primary" disabled={working || !ids.length || ids.length>250} onClick={()=>void download(ids)}>
        {t("批量导出","Export selected")} · {ids.length}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    <div ref={box}>{detail && <LineInfo reload={reload} key={detail} id={detail} t={t} close={()=>setDetail("")}/>}</div>
    {rows.length===0 ? <p>{t("没有匹配的号码。","No matching lines.")}</p> :
      <div className="gg-scroll"><table><thead><tr>
        <th><input type="checkbox" aria-label={t("本页全选","Select page")} checked={all}
          onChange={()=>setChosen(all?ids.filter(id=>!rows.some(r=>r.id===id)):[...new Set([...ids,...rows.map(r=>r.id)])])}/></th>
        <th>{t("手机号","Number")}</th>
        {!compact && <th aria-sort="descending">{purchaseLabel} <span aria-hidden="true">↓</span><small>{purchaseBasis}</small></th>}
        {inventory && <th>{t("归属","Allocation")}</th>}
        {!compact && <th>{t("线路状态","Line status")}</th>}<th>{t("话费","Airtime")}</th>{!compact && <th>{t("有效期","Valid until")} (UTC+8)</th>}
        <th>{t("操作","Actions")}</th>
      </tr></thead>
      <tbody>{rows.map(row=><tr key={row.id}>
        <td><input type="checkbox" checked={ids.includes(row.id)} aria-label={"+"+row.number}
          onChange={()=>setChosen(ids.includes(row.id)?ids.filter(id=>id!==row.id):[...ids,row.id])}/></td>
        <td><strong>+{row.number}</strong>{row.nickname && <small>{row.nickname}</small>}<small>ICCID · {row.iccid.slice(-6)}</small></td>
        {!compact && <td className="gg-purchase-time" data-label={purchaseLabel+" ↓ ("+purchaseBasis+")"}><PurchaseTime value={row.purchasedAt}/></td>}
        {row.state && <td className="gg-allocation"><span className={"gg-state gg-"+row.state}>{row.reserved && row.state==="private"?t("保留自用","Reserved"):states[row.state]}</span></td>}
        {!compact && <td data-label={t("线路状态","Line status")}><span className={"gg-state "+(row.status==="active"?"gg-listed":"")}>{lineStatus(row.status,t)}</span></td>}
        <td data-label={t("话费","Airtime")}>{euro(row.balance)}</td>
        {!compact && <td data-label={t("有效期 (UTC+8)","Valid until (UTC+8)")}>{stamp(row.validUntil)}</td>}
        <td><button className="gg-link" type="button" onClick={()=>{setDetail(row.id);box.current?.scrollIntoView({block:"center"});}}>
          {inventory?t("详情与续费","Details & top-up"):t("详情","Details")}</button><button className="gg-link" type="button" disabled={working} onClick={()=>void download([row.id])}>Excel</button></td>
      </tr>)}</tbody></table></div>}
    {matched.length>size && <div className="gg-pager">
      <button type="button" disabled={!current} onClick={()=>setPage(current-1)}>‹ {t("上一页","Previous")}</button>
      {current+1} / {Math.ceil(matched.length/size)}
      <button type="button" disabled={(current+1)*size>=matched.length} onClick={()=>setPage(current+1)}>{t("下一页","Next")} ›</button>
    </div>}
    <small>{t("Excel 内含二维码和安装密钥，请妥善保管。","Excel files contain private installation codes. Store them securely.")}</small>
  </div>;
}
export function GgOrder({id}:{id:string}) {
  const t=useCopy();
  const [items,setItems]=useState<Row[]>();
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    let active=true;
    api<Order>("order",{id}).then(r=>{if(active)setItems(r.items);}).catch(()=>{if(active)setFailed(true);});
    return ()=>{active=false;};
  },[id]);
  return <section className="lumen-order-section gg" data-lumen-no-translate="">
    <h3>{t("安装详情","Installation details")}</h3>
    {items?<LineTable items={items} t={t} compact/>:<p>{failed?t("读取失败","Could not load"):t("读取中…","Loading…")}</p>}
    <a href="/?market=estonia-mobile#gg-guide">{t("安装与常见问题","Installation & FAQs")}</a>
  </section>;
}

export function EstoniaMarket({onManage,search}:{onManage:()=>void;search:NumberSearch}) {
  const t=useCopy();
  const [market,setMarket]=useState<Omit<Market,"mine">>();
  const [quantity,setQuantity]=useState(1);
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const [notice,setNotice]=useState<unknown>(null);
  const [last,setLast]=useState<Order>();
  const [reload,setReload]=useState(0);
  const [section,setSection]=useState("rates");
  useEffect(()=>{
    const update=()=>setSection(location.hash==="#gg-guide"?"guide":location.hash==="#gg-map"?"map":"rates");
    update();
    if(location.hash.startsWith("#gg-")) requestAnimationFrame(()=>document.getElementById("gg-rates")?.scrollIntoView());
    window.addEventListener("hashchange",update);
    return ()=>window.removeEventListener("hashchange",update);
  },[]);
  useEffect(()=>{
    if(search.value && location.hash==="#gg-guide") select("rates");
  },[search.value]);
  function select(key:string) {
    if(key==="guide")search.set("");
    setSection(key);
    window.history.replaceState(window.history.state,"","#gg-"+key);
  }
  const submitting=useRef(false);
  const req=useRef<{requestId:string;quantity:number;quotedRaw:number;fulfilment:string} | null>(null);
  useEffect(()=>{
    let active=true;
    api<Omit<Market,"mine">>("offer").then(m=>{
      if (!active) return;
      setFailed(false);
      setMarket(m);
      setQuantity(n=>Math.max(1,Math.min(n,m.available || 1)));
    }).catch(()=>{if(active)setFailed(true);});
    return ()=>{active=false;};
  },[reload]);
  useEffect(()=>{
    if(!market?.pending) return;
    const timer=setInterval(()=>setReload(n=>n+1),15_000);
    return ()=>clearInterval(timer);
  },[market?.pending]);
  const total=(market?.unitRaw||0)*quantity;
  const newLine=!!market?.onDemand;
  const max=Math.max(1,Math.min(market?.available||1,25));
  const refresh=()=>setReload(n=>n+1);
  async function buy() {
    if (!market || submitting.current || !quantity || quantity>max) return;
    const fulfilment=newLine?"new":"stock";
    if (!window.confirm(t(`确认从余额支付 ${money(total)} 购买 ${quantity} 张 +372 号码卡？${newLine?"将新开一张含 €1 话费的号码卡。":""}`,
      `Pay ${money(total)} from your balance for ${quantity} × +372 eSIM?${newLine?" This provisions a new number with €1 airtime.":""}`))) return;
    submitting.current=true;
    setBusy(true);setNotice("");setLast(undefined);
    if (!req.current || req.current.quantity!==quantity || req.current.quotedRaw!==total || req.current.fulfilment!==fulfilment) {
      req.current={requestId:crypto.randomUUID(),quantity,quotedRaw:total,fulfilment};
    }
    try {
      const result=await api<Order>("buy",req.current);
      req.current=null;
      if (!result.pending) setLast(result);
      setQuantity(1);
      window.dispatchEvent(new Event("pageshow"));
    } catch(e){
      if(e instanceof Error && e.message==="Provider declined") req.current=null;
      setNotice(e);
    } finally {submitting.current=false;setBusy(false);refresh();}
  }
  return <div className="gg gg-market gg-store" data-lumen-no-translate="">
    <section className="gg-panel gg-product">
      <div className="gg-title gg-product-header">
        <h2>{t("号码套餐","Number plan")}</h2>
        <div className="gg-links">
          {market && <span>{t("可用余额","Available balance")} <strong>{money(market.balanceRaw)}</strong></span>}
          <button type="button" onClick={onManage}>{t("管理已购号码","Manage numbers")}</button>
        </div>
      </div>
      {failed?<p role="alert">{t("未能获取最新库存。","Couldn't refresh availability.")} <button type="button" onClick={refresh}>{t("刷新","Refresh")}</button></p>:
      !market?<p role="status">{t("正在核对库存…","Checking stock…")}</p>:<>
        <div className="gg-plan-row">
          <div className="gg-plan-name"><span className="gg-flag" aria-hidden="true"/><div><strong>{t("爱沙尼亚预付费 eSIM","Estonia prepaid eSIM")}</strong>
            <small>+372 · {t("移动号码","Mobile number")}</small></div></div>
          <div><small>{t("计费方式","Billing")}</small><b>{t("按量计费 · 无月租","Pay as you go · No monthly fee")}</b></div>
          <div><small>{t("开卡方式","Availability")}</small><b>{market.available?t('现货 '+market.available+' 张',market.available+' in stock'):newLine?t("按需开新号","New line on demand"):t("暂时缺货","Sold out")}</b>
            {newLine && <small>{t("含 €1 话费","Includes €1 airtime")}</small>}</div>
          <div><small>{t("单价","Unit price")}</small><strong className="gg-price">{money(market.unitRaw)}</strong></div>
          <div className="gg-plan-pay">
          {!newLine && <div className="gg-title"><span>{t("数量","Quantity")}</span><div className="gg-step">
            <button type="button" aria-label={t("减少","Decrease")} disabled={busy || quantity<=1} onClick={()=>setQuantity(quantity-1)}>−</button>
            <b>{quantity}</b><button type="button" aria-label={t("增加","Increase")} disabled={busy || quantity>=max} onClick={()=>setQuantity(quantity+1)}>+</button>
          </div></div>}
          <button className="gg-primary gg-buy" disabled={busy || !market.enabled || (!market.available&&!newLine) || !!market.pending || total>market.balanceRaw} type="button" onClick={()=>void buy()}>
            {busy?t("正在核对订单…","Confirming…"):market.pending?t("开卡确认中","Activation pending"):t("确认购买","Buy now")+" · "+money(total)}</button>
            {total>market.balanceRaw && <a href="/?section=wallet&action=recharge">{t("余额不足，前往充值","Insufficient balance · Top up")}</a>}
          </div>
        </div>
        <p className="gg-plan-note">{newLine?t("每单开通一个普通号码。","One new standard number per order. "):t("库存号码的卡内余额以详情为准。","Airtime varies by line. ")}
          {t("请先确认设备支持 eSIM 和目的地覆盖。首次联网后，短信可能需要两个工作日开通，第三方验证码不保证送达。",
            "Check eSIM compatibility and local coverage first. SMS activation may take two working days after connecting. Third-party codes are not guaranteed.")}</p>
      </>}
    </section>
    {!!notice && <p role="alert">{errorText(notice,t)}</p>}
    {market?.pending && <section className="gg-panel" role="status">{market.pending} · {t("余额已预留，正在核对开卡结果，请勿重复下单。","Funds reserved. Checking activation. Please do not reorder.")}</section>}
    {last && <section className="gg-panel"><div className="gg-title" role="status"><h2>{t("购买成功","Purchase complete")}</h2><p>{last.id}</p><button type="button" onClick={onManage}>{t("查看已购号码","View my numbers")}</button></div></section>}
    <section className="gg-panel gg-coverage" id="gg-rates">
      <div className="gg-subnav" role="group" aria-label={t("号码使用信息","Line information")}>
        {[["rates",t("覆盖及资费","Coverage & rates")],["map",t("覆盖地图","Coverage map")],["guide",t("安装与常见问题","Setup & FAQs")]].map(([id,label])=>
          <button type="button" key={id} aria-pressed={section===id} onClick={()=>select(id)}>{label}</button>)}
      </div>
      {section==="guide"?<Guide t={t}/>:<EstoniaRates t={t} search={search} map={section==="map"}/>}
    </section>
  </div>;
}

export function EstoniaLines({search}:{search:NumberSearch}) {
  const t=useCopy();
  const [market,setMarket]=useState<Market>();
  const [inventory,setInventory]=useState<Inventory>();
  const [busy,setBusy]=useState(true);
  const [failed,setFailed]=useState(false);
  const [reload,setReload]=useState(0);
  const refresh=()=>setReload(n=>n+1);
  useEffect(()=>{
    let active=true;
    setBusy(true);setFailed(false);
    api<Market>("market").then(async m=>{
      if(!active)return;
      setMarket(m);
      if(!m.isAdmin)return;
      const lines=await api<Inventory>("inventory",{refresh:reload>0});
      if(active)setInventory(lines);
    }).catch(()=>{if(active)setFailed(true);}).finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[reload]);
  useEffect(()=>{
    if(!market?.pending)return;
    const timer=setInterval(refresh,15000);
    return ()=>clearInterval(timer);
  },[market?.pending]);
  return <div className="gg gg-market gg-management" id="gg-lines" data-lumen-no-translate="">
    <section className="gg-panel">
      <div className="gg-title gg-line-title">
        <h2><span className="gg-flag" aria-hidden="true"/>{market?.isAdmin?t("全部爱沙尼亚号码","All Estonian lines"):t("我的爱沙尼亚号码","My Estonian lines")}</h2>
        <div className="gg-links">
          <a href="/?market=estonia-mobile#gg-rates">{t("覆盖及资费","Coverage & rates")}</a>
          <a href="/?market=estonia-mobile#gg-guide">{t("安装指南","Setup guide")}</a>
          <button type="button" onClick={refresh} disabled={busy}>{busy?t("同步中…","Syncing…"):market?.isAdmin?t("同步线路","Sync lines"):t("刷新","Refresh")}</button>
          <a className="gg-add" href="/?market=estonia-mobile">{t("购买号码","Buy number")}</a>
        </div>
      </div>
      {failed && <p role="alert">{t("同步失败，请重试。已显示的数据可能不是最新。","Sync failed. Retry to update the data shown.")}</p>}
      {market?.isAdmin && inventory && <>
        <div className="gg-stats">
          <div><small>{t("上游号码","Provider lines")}</small><b>{inventory.items.length}</b></div>
          {inventory.direct?<div><small>{t("自用号码","Private lines")}</small><b>{inventory.items.filter(i=>i.state==="private").length}</b></div>:
            <div><small>{t("可售现货","In stock")}</small><b>{inventory.listed}</b></div>}
          <div><small>{t("话费耗尽","No airtime")}</small><b>{inventory.items.filter(i=>i.balance!=null&&Number(i.balance)<=0).length}</b></div>
          <div><small>{t("已售","Sold")}</small><b>{inventory.items.filter(i=>i.state==="sold").length}</b></div>
          <div><small>{t("上游钱包","Provider wallet")}</small><b>{euro(inventory.balance)}</b></div>
        </div>
        <small>{t("同步时间","Last sync")} {stamp(inventory.at)} (UTC+8) · {t("含已售号码。话费耗尽时通知管理员，点击 Telegram 按钮可充 €1。","Includes sold lines. Zero balances trigger an admin alert with a €1 top-up button.")}</small>
        <small>{inventory.botReady?t("Telegram 提醒已连接","Telegram alerts connected"):t("等待 Telegram 机器人连接","Waiting for Telegram bot connection")}</small>
        {inventory.stale && <p role="alert">{t("上游暂不可用，正在显示上次同步的资料。","Provider offline. Showing the last synced data.")}</p>}
        {inventory.pending.map(row=><p role="status" key={row.id}>{t("开卡待核对","Activation pending")} · {row.id} · {stamp(row.at)}</p>)}
        <LineTable search={search} items={inventory.items} t={t} direct={market.direct} manager={!market.direct && market.manager && market.enabled} reload={refresh}/>
      </>}
      {market && !market.isAdmin && <>
        {market.pending && <p role="status">{market.pending} · {t("开卡确认中，请勿重复购买。","Activation pending. Please do not reorder.")}</p>}
        {market.mine.length?<LineTable search={search} items={market.mine} t={t}/>:<p>{t("还没有已购号码，开卡后可在这里查看安装码、话费和有效期。","No numbers yet. Installation codes, airtime and validity will appear here after purchase.")}</p>}
      </>}
    </section>
  </div>;
}
