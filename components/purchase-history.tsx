"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { GgOrder } from "./estonia-mobile";

const categories = {
  all: "全部记录",
  esim: "eSIM",
  estonia: "爱沙尼亚手机号",
  digital: "数字商品",
  warehouse: "库存商品",
  address: "地址生成订单",
  template: "模版下载",
} as const;

type Category = keyof typeof categories;
type ProductCategory = Exclude<Category, "all">;
type PurchaseRecord = {
  id: string;
  category: ProductCategory;
  kind: string;
  name: string;
  quantity: number;
  amountRaw: number | null;
  status: string;
  createdAt: string;
  buyer?: { id: string; name: string | null; email: string | null };
};
type PurchasePage = {
  records: PurchaseRecord[];
  nextCursor: string | null;
  unavailable: ProductCategory[];
};

const recordKinds: Record<string, string> = {
  esim_purchase: "eSIM 购买",
  gg_line: "爱沙尼亚手机号",
  esim_renewal: "eSIM 续订",
  digital_order: "数字商品",
  warehouse_claim: "库存商品",
  template_download: "模版下载",
  address_order: "地址生成订单",
};

const statuses: Record<string, string> = {
  uncertain: "待核对",
  allocating: "等待分配",
  ready: "已交付",
  rejected: "未完成",
  queued: "等待处理",
  submitting: "正在提交",
  succeeded: "已续订",
  not_sent: "尚未发送",
  delivered: "已交付",
  claimed: "已认领",
  delivery_failed: "邮件发送失败",
  delivery_uncertain: "邮件交付待核对",
  complete: "下载完成",
  started: "已开始下载",
  filling: "正在填写",
  payment_pending: "等待付款",
  payment_confirmed: "等待交付",
  generating: "正在生成",
  failed: "处理失败",
  processing: "处理中",
  refunded: "已退款",
  cancelled: "已取消",
};

const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Singapore",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const amountFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });

type EsimCard = {
  esimTranNo: string;
  orderNo: string;
  packageName: string;
  packageCode: string | null;
  iccid: string | null;
  imsi: string | null;
  msisdn: string | null;
  eid: string | null;
  apn: string | null;
  pin: string | null;
  puk: string | null;
  activationCode: string | null;
  qrCodeUrl: string | null;
  esimStatus: string;
  smdpStatus: string;
  activateTime: string | null;
  expiredTime: string | null;
  totalVolume: number;
  orderUsage: number;
  usageReported?: boolean;
  expiryKind?: string;
};

type PurchaseDetail = {
  record: PurchaseRecord;
  updatedAt: string | null;
  orderNo?: string | null;
  resourceIds?: string[];
  lines?: { name: string; packageCode: string | null; count: number; unitRaw: number | null }[];
  batchId?: string | null;
  receipt?: string | null;
  cardLabel?: string | null;
  maskedIccid?: string | null;
  expiresAt?: string | null;
  totalVolume?: number | null;
  totalDuration?: number | null;
  itemId?: string | null;
  bytes?: number | null;
  downloaded?: number | null;
  recipient?: string | null;
  delivered?: number;
  failed?: number;
  country?: string | null;
  productType?: string | null;
  tradeNo?: string | null;
};

const cardStates: Record<string, string> = {
  GOT_RESOURCE: "待激活", IN_USE: "使用中", USED_UP: "已用尽", USED_EXPIRED: "已过期",
  UNUSED_EXPIRED: "未使用过期", CANCEL: "已取消", SUSPENDED: "已暂停", REVOKED: "已撤销",
};
const formatTime = (value?: string | null) => value && Number.isFinite(Date.parse(value))
  ? dateFormat.format(new Date(value)) : "—";
const formatPrice = (raw: number | null) => typeof raw === "number" && Number.isSafeInteger(raw)
  ? `${amountFormat.format(raw / 10000)} U` : "—";
function size(bytes?: number | null) {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  const unit = Math.min(4, Math.floor(Math.log2(Math.max(bytes, 1)) / 10));
  return `${Number((bytes / 1024 ** unit).toFixed(2))} ${["B", "KB", "MB", "GB", "TB"][unit]}`;
}

function Status({ value }: { value: string }) {
  return <span className="lumen-purchase-status" data-status={value}>{statuses[value] || "待确认"}</span>;
}

function Buyer({ record }: { record: PurchaseRecord }) {
  const buyer = record.buyer;
  if (!buyer) return null;
  return (
    <span className="lumen-purchase-account" data-lumen-no-translate="">
      {buyer.name && buyer.name !== buyer.email && <strong>{buyer.name}</strong>}
      <span>{buyer.email || buyer.id}</span>
    </span>
  );
}

function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "lumen-order-wide" : undefined}>
      <dt>{label}</dt><dd>{children === "" || children == null ? "—" : children}</dd>
    </div>
  );
}

function CopyValue({ value }: { value: string }) {
  const [feedback, setFeedback] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback("已复制");
    } catch {
      setFeedback("请手动复制");
    }
  }
  return (
    <span className="lumen-order-code">
      <code>{value}</code>
      <button type="button" onClick={copy} aria-live="polite">{feedback || "复制"}</button>
    </span>
  );
}

function LiveCard({ card }: { card: EsimCard }) {
  const [reveal, setReveal] = useState(false);
  const [imageError, setImageError] = useState(false);
  const qr = card.qrCodeUrl && /^https:\/\//i.test(card.qrCodeUrl) ? card.qrCodeUrl : null;
  const usage = card.usageReported === false ? "—" : size(card.orderUsage);
  return (
    <div className="lumen-order-card">
      <h4 data-lumen-no-translate="">{card.packageName}</h4>
      <dl>
        <Field label="卡状态">{cardStates[card.esimStatus] || card.esimStatus}</Field>
        <Field label="已用流量 / 总流量">{usage} / {size(card.totalVolume)}</Field>
        <Field label="激活时间">{formatTime(card.activateTime)}</Field>
        <Field label={card.expiryKind === "activation" ? "激活截止时间" : "当前套餐到期时间"}>{formatTime(card.expiredTime)}</Field>
        <Field label="套餐代码"><code>{card.packageCode || "—"}</code></Field>
        <Field label="ICCID"><code>{card.iccid ? reveal ? card.iccid : `••••${card.iccid.slice(-4)}` : "—"}</code></Field>
        <Field label="SM-DP+">{card.smdpStatus}</Field>
        <Field label="APN">{card.apn}</Field>
      </dl>
      <button type="button" className="lumen-purchase-secondary" aria-expanded={reveal} onClick={() => setReveal(!reveal)}>
        {reveal ? "隐藏安装信息" : "查看二维码与完整编号"}
      </button>
      {reveal && (
        <div className="lumen-order-install">
          {qr && !imageError
            ? <img width={172} height={172} referrerPolicy="no-referrer" src={qr} onError={() => setImageError(true)} alt="eSIM 安装二维码" />
            : <p>{imageError ? "二维码暂时无法加载" : "供应商尚未返回二维码"}</p>}
          <dl>
            <Field label="eSIM 激活码（AC）" wide>{card.activationCode && <CopyValue value={card.activationCode} />}</Field>
            <Field label="ICCID" wide>{card.iccid && <CopyValue value={card.iccid} />}</Field>
            <Field label="IMSI">{card.imsi}</Field>
            <Field label="MSISDN">{card.msisdn}</Field>
            <Field label="EID" wide>{card.eid}</Field>
            <Field label="PIN / PUK" wide>{[card.pin, card.puk].filter(Boolean).join(" / ")}</Field>
          </dl>
        </div>
      )}
    </div>
  );
}

// Only use cards included in this session's authorized overview and linked to the selected order.
function OrderCards({ info, esims }: { info: PurchaseDetail; esims?: EsimCard[] }) {
  const ids = info.resourceIds || [];
  const [index, setIndex] = useState(0);
  const [refreshed, setRefreshed] = useState<EsimCard[]>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const id = ids[index];
  const card = (refreshed || esims)?.find((item) =>
    item.esimTranNo === id && (!info.orderNo || info.orderNo === item.orderNo));
  async function refresh() {
    setPending(true);
    setFailed(false);
    try {
      const response = await fetch("/api/esim/overview", { cache: "no-store" });
      if (!response.ok) throw Error();
      const data = await response.json() as { history?: { items?: EsimCard[] } };
      if (!Array.isArray(data.history?.items)) throw Error();
      setRefreshed(data.history.items.filter((item: EsimCard) => ids.includes(item.esimTranNo)));
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }
  if (!ids.length) return <p className="lumen-order-hint">此订单暂无已关联的 eSIM。</p>;
  return (
    <section className="lumen-order-section">
      <div className="lumen-order-row">
        <h3>当前 eSIM 信息</h3>
        <button type="button" disabled={pending} onClick={refresh} className="lumen-purchase-link">{pending ? "正在刷新…" : "刷新卡信息"}</button>
      </div>
      {ids.length > 1 && (
        <label className="lumen-order-switch">
          <span>选择 eSIM</span>
          <select value={index} onChange={(event) => setIndex(Number(event.target.value))}>
            {ids.map((value, i) => <option key={value} value={i}>{i + 1} / {ids.length} · {value}</option>)}
          </select>
        </label>
      )}
      <dl><Field label="eSIM 交易号" wide><CopyValue key={id} value={id} /></Field></dl>
      {failed && <p role="alert">卡信息刷新失败，请稍后重试。</p>}
      {card ? <LiveCard key={id} card={card} /> : <p className="lumen-order-hint">当前卡信息尚未同步，可稍后刷新。</p>}
    </section>
  );
}

function ProductDetails({ info, esims }: { info: PurchaseDetail; esims?: EsimCard[] }) {
  const record = info.record;
  return (
    <div>
      {record.kind === "gg_line" && record.status === "delivered" && <GgOrder id={record.id} />}
      {record.kind === "esim_purchase" && (
        <section className="lumen-order-section">
          <h3>购买明细</h3>
          <dl><Field label="供应商订单号" wide>{info.orderNo && <CopyValue value={info.orderNo} />}</Field></dl>
          {info.lines?.map((line, index) => (
            <div className="lumen-order-line" key={index}>
              <span data-lumen-no-translate="">{line.name} <small>{line.packageCode}</small></span>
              <strong>{formatPrice(line.unitRaw)} × {line.count}</strong>
            </div>
          ))}
        </section>
      )}
      {record.kind === "esim_renewal" && (
        <section className="lumen-order-section">
          <h3>本次续订回执</h3>
          <dl>
            <Field label="原套餐">{info.cardLabel}</Field>
            <Field label="ICCID">{info.maskedIccid}</Field>
            <Field label="续订批次号" wide><code>{info.batchId || "—"}</code></Field>
            <Field label="续订回执号" wide>{info.receipt && <CopyValue value={info.receipt} />}</Field>
            <Field label="本次续订后到期时间">{formatTime(info.expiresAt)}</Field>
            <Field label="本次续订后总流量">{size(info.totalVolume)}</Field>
            {info.totalDuration != null && <Field label="总有效期（天）">{info.totalDuration}</Field>}
          </dl>
        </section>
      )}
      {record.category === "esim" && <OrderCards info={info} esims={esims} />}
      {record.kind === "digital_order" && (
        <section className="lumen-order-section">
          <h3>数字商品交付</h3>
          <dl>
            <Field label="商品分类">{info.productType}</Field>
            <Field label="交付状态"><Status value={record.status} /></Field>
            {record.amountRaw != null && record.quantity > 0 && record.amountRaw % record.quantity === 0 && (
              <Field label="成交单价" wide>{formatPrice(record.amountRaw / record.quantity)}</Field>
            )}
            <Field label="供应商交易号" wide>{info.tradeNo && <CopyValue value={info.tradeNo} />}</Field>
          </dl>
        </section>
      )}
      {record.kind === "warehouse_claim" && (
        <section className="lumen-order-section">
          <h3>认领与邮件交付</h3>
          <dl>
            <Field label="库存批次" wide>{info.batchId}</Field>
            <Field label="国家或地区">{info.country}</Field>
            <Field label="接收邮箱">{info.recipient}</Field>
            <Field label="邮件已发送">{info.delivered}</Field>
            <Field label="邮件发送失败">{info.failed}</Field>
          </dl>
        </section>
      )}
      {record.kind === "address_order" && (
        <section className="lumen-order-section">
          <h3>交付信息</h3>
          <dl>
            <Field label="模版编号">{info.itemId}</Field>
            <Field label="接收邮箱">{info.recipient}</Field>
          </dl>
        </section>
      )}
      {record.kind === "template_download" && (
        <section className="lumen-order-section">
          <h3>下载信息</h3>
          <dl>
            <Field label="模版编号">{info.itemId}</Field>
            <Field label="已下载 / 文件大小">{size(info.downloaded)} / {size(info.bytes)}</Field>
          </dl>
        </section>
      )}
    </div>
  );
}

function OrderDialog({ endpoint, selected, esims, dismiss }: {
  endpoint: string;
  selected: PurchaseRecord;
  esims?: EsimCard[];
  dismiss: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [detail, setDetail] = useState<PurchaseDetail>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ kind: selected.kind, id: selected.id });
    if (selected.buyer) params.set("buyerId", selected.buyer.id);
    async function load() {
      try {
        const response = await fetch(`${endpoint}/detail?${params}`, {
          cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw Error();
        const result = await response.json() as PurchaseDetail;
        if (result.record?.id !== selected.id || result.record.kind !== selected.kind ||
            result.record.buyer?.id !== selected.buyer?.id) throw Error();
        if (!controller.signal.aborted) setDetail(result);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [endpoint, selected, attempt]);

  const record = detail?.record ?? selected;
  return (
    <dialog className="lumen-order-dialog" ref={ref} aria-labelledby="lumen-order-heading"
      onCancel={dismiss} onClick={(event) => { if (event.target === event.currentTarget) dismiss(); }}>
      <div className="lumen-order-shell">
        <header className="lumen-order-row">
          <h2 id="lumen-order-heading">订单详情</h2>
          <button type="button" aria-label="关闭" onClick={dismiss}>×</button>
        </header>
        <div className="lumen-order-body">
          <div className="lumen-order-intro">
            <div className="lumen-order-row">
              <span>{recordKinds[record.kind]}</span><Status value={record.status} />
            </div>
            <h3 data-lumen-no-translate="">{record.name}</h3>
            <div className="lumen-order-row">
              <span><span>数量</span> × {record.quantity}</span>
              <strong>{formatPrice(record.amountRaw)}</strong>
            </div>
          </div>
          <dl className="lumen-order-meta">
            {record.buyer && <Field label="购买人" wide><Buyer record={record} /></Field>}
            <Field label="订单号" wide><CopyValue value={record.id} /></Field>
            <Field label="交易时间">{formatTime(record.createdAt)}</Field>
            <Field label="最近更新时间">{formatTime(detail?.updatedAt)}</Field>
          </dl>
          {detail ? <ProductDetails info={detail} esims={esims} /> : failed ? (
            <div className="lumen-purchase-message" role="alert">
              <p>订单详情暂时无法加载。</p>
              <button type="button" className="lumen-purchase-secondary" onClick={() => {
                setFailed(false);
                setAttempt((previous) => previous + 1);
              }}>重试</button>
            </div>
          ) : <p className="lumen-purchase-message" role="status">正在加载订单详情…</p>}
        </div>
      </div>
    </dialog>
  );
}

export default function PurchaseHistory({ onOpenEsim, allUsers = false, esims, onSwitchScope }: {
  onOpenEsim?: () => void;
  allUsers?: boolean;
  esims?: EsimCard[];
  onSwitchScope?: () => void;
}) {
  const endpoint = allUsers ? "/api/commerce/admin/purchase-history" : "/api/commerce/purchase-history";
  const [selected, setSelected] = useState<PurchaseRecord | null>(null);
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<Category>("all");
  const [records, setRecords] = useState<PurchaseRecord[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState<ProductCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [requestAttempt, setRequestAttempt] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    const params = new URLSearchParams({ category });
    if (search) params.set("q", search);
    if (cursor) params.set("cursor", cursor);
    async function load() {
      try {
        const response = await fetch(`${endpoint}?${params}`, {
          cache: "no-store", signal: request.signal,
        });
        if (!response.ok) throw new Error("Purchase history unavailable");
        const page = await response.json() as PurchasePage;
        if (!Array.isArray(page.records) || !Array.isArray(page.unavailable)) {
          throw new Error("Invalid purchase history response");
        }
        if (request.signal.aborted) return;
        setRecords((previous) => cursor ? [...previous, ...page.records] : page.records);
        setUnavailable((previous) => cursor ? [...new Set([...previous, ...page.unavailable])] : page.unavailable);
        setNextCursor(typeof page.nextCursor === "string" && page.nextCursor !== cursor ? page.nextCursor : null);
      } catch {
        if (!request.signal.aborted) setError(true);
      } finally {
        if (!request.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => request.abort();
  }, [category, cursor, endpoint, search, requestAttempt]);

  function filter(next: Category, value: string) {
    if (category === next && value === search) return;
    setCategory(next);
    setSearch(value);
    setRecords([]);
    setCursor(null);
    setNextCursor(null);
    setUnavailable([]);
    setError(false);
    setLoading(true);
  }

  function retry() {
    setError(false);
    setLoading(true);
    setRequestAttempt((attempt) => attempt + 1);
  }

  function reload() {
    setCursor(null);
    setNextCursor(null);
    retry();
  }

  function loadMore() {
    if (!nextCursor || loading) return;
    setError(false);
    setLoading(true);
    setCursor(nextCursor);
  }

  return (
    <section className="lumen-purchase-history" aria-labelledby="lumen-purchase-history-title">
      <div className="lumen-purchase-heading">
        <div>
          <h1 id="lumen-purchase-history-title">{allUsers ? "全部购买记录" : "我的购买"}</h1>
          <p>{allUsers ? "查看所有用户的购买、续订和交付记录。" : "按商品类型查找购买、续订和交付记录。"}</p>
        </div>
        <div className="lumen-purchase-actions">
          {onSwitchScope && <button type="button" className="lumen-purchase-secondary"
            onClick={()=>{window.location.href="/?market=estonia-mobile#gg-lines";}}>管理爱沙尼亚号码</button>}
          {onSwitchScope && <button type="button" className="lumen-purchase-secondary" onClick={onSwitchScope}>
            {allUsers ? "返回我的购买" : "全部购买记录"}
          </button>}
          {onOpenEsim && <button type="button" className="lumen-purchase-primary" onClick={onOpenEsim}>管理 eSIM</button>}
        </div>
      </div>
      <form className="lumen-order-search" role="search" onSubmit={(event) => {
        event.preventDefault();
        if (search === draft.trim()) reload();
        else filter(category, draft.trim());
      }}>
        <input type="search" aria-label="搜索购买记录" autoComplete="off" maxLength={254} value={draft}
          placeholder={allUsers ? "搜索购买人、邮箱或订单号" : "搜索订单号或交易号"}
          onChange={(event) => {
            setDraft(event.target.value);
            if (!event.target.value && search) filter(category, "");
          }} />
        <button type="submit" className="lumen-purchase-primary">搜索</button>
        {(search || draft) && <button type="button" className="lumen-purchase-secondary" onClick={() => {
          setDraft("");
          filter(category, "");
        }}>清空</button>}
      </form>

      <div className="lumen-purchase-filters" role="group" aria-label="按商品类型筛选">
        {(Object.keys(categories) as Category[]).map((value) => (
          <button type="button" key={value} className="lumen-purchase-filter"
            aria-pressed={category === value} onClick={() => filter(value, search)}>
            {categories[value]}
          </button>
        ))}
      </div>

      <div className="lumen-purchase-list" aria-busy={loading}>
        {unavailable.length > 0 && (
          <div className="lumen-purchase-notice" role="status">
            <div>
              <p>部分购买记录暂时无法加载。</p>
              <ul aria-label="暂不可用的商品类型">
                {unavailable.map((value) => <li key={value}>{categories[value]}</li>)}
              </ul>
            </div>
            <button type="button" className="lumen-purchase-secondary" onClick={reload} disabled={loading}>刷新记录</button>
          </div>
        )}
        {records.length > 0 && (
          <table className="lumen-purchase-table" data-all-users={allUsers} aria-label="购买记录">
            <thead>
              <tr>
                <th scope="col">商品</th>
                {allUsers && <th scope="col">购买人</th>}
                <th scope="col">数量</th><th scope="col">金额</th><th scope="col">订单状态</th>
                <th scope="col">交易时间</th><th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {records.map((record) => (
                <tr key={`${record.kind}:${record.id}:${record.buyer?.id || ""}`}>
                  <td>
                    <p className="lumen-purchase-kind">{recordKinds[record.kind] || categories[record.category]}</p>
                    <p className="lumen-purchase-name" data-lumen-no-translate="">{record.name}</p>
                    <code>{record.id}</code>
                  </td>
                  {allUsers && <td className="lumen-purchase-buyer" data-label="购买人"><Buyer record={record} /></td>}
                  <td data-label="数量">{record.quantity}</td>
                  <td data-label="金额">{formatPrice(record.amountRaw)}</td>
                  <td data-label="订单状态"><Status value={record.status} /></td>
                  <td data-label="交易时间"><time dateTime={record.createdAt}>{formatTime(record.createdAt)}</time></td>
                  <td className="lumen-purchase-detail-action">
                    <button type="button" className="lumen-purchase-link" aria-haspopup="dialog" onClick={() => setSelected(record)}>查看详情</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {error && (
          <div className="lumen-purchase-message" role="status">
            <p>购买记录暂时无法加载。</p>
            <button type="button" className="lumen-purchase-secondary" onClick={retry}>重试</button>
          </div>
        )}
        {loading && <p className="lumen-purchase-message" role="status">正在加载购买记录…</p>}
        {!loading && !error && unavailable.length === 0 && records.length === 0 && (
          <p className="lumen-purchase-message">{search ? "没有找到匹配的订单。" : "此分类暂无购买记录。"}</p>
        )}
        {nextCursor && !error && !loading && (
          <div className="lumen-purchase-more">
            <button type="button" className="lumen-purchase-secondary" onClick={loadMore}>加载更多</button>
          </div>
        )}
      </div>
      {selected && <OrderDialog endpoint={endpoint} selected={selected} esims={esims} dismiss={() => setSelected(null)} />}
    </section>
  );
}
