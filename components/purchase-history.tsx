"use client";

import { useEffect, useState } from "react";

const categories = {
  all: "全部记录",
  esim: "eSIM",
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
};
type PurchasePage = {
  records: PurchaseRecord[];
  nextCursor: string | null;
  unavailable: ProductCategory[];
};

const recordKinds: Record<string, string> = {
  esim_purchase: "eSIM 购买",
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

export default function PurchaseHistory({ onOpenEsim }: {
  onOpenEsim: () => void;
}) {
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
    if (cursor) params.set("cursor", cursor);
    async function load() {
      try {
        const response = await fetch(`/api/commerce/purchase-history?${params}`, {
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
  }, [category, cursor, requestAttempt]);

  function showCategory(next: Category) {
    if (category === next) return;
    setCategory(next);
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
          <h1 id="lumen-purchase-history-title">我的购买</h1>
          <p>按商品类型查找购买、续订和交付记录。</p>
        </div>
        <button type="button" className="lumen-purchase-primary" onClick={onOpenEsim}>管理 eSIM</button>
      </div>

      <div className="lumen-purchase-filters" role="group" aria-label="按商品类型筛选">
        {(Object.keys(categories) as Category[]).map((value) => (
          <button type="button" key={value} className="lumen-purchase-filter"
            aria-pressed={category === value} onClick={() => showCategory(value)}>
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
          <table className="lumen-purchase-table" aria-label="购买记录">
            <thead>
              <tr><th scope="col">商品</th><th scope="col">数量</th><th scope="col">金额</th><th scope="col">订单状态</th><th scope="col">交易时间</th></tr>
            </thead>
            <tbody>
              {records.map((record) => (
                <tr key={`${record.kind}:${record.id}`}>
                  <td>
                    <p className="lumen-purchase-kind">{recordKinds[record.kind] || categories[record.category]}</p>
                    <p className="lumen-purchase-name" data-lumen-no-translate="">{record.name}</p>
                    <code>{record.id}</code>
                  </td>
                  <td data-label="数量">{record.quantity}</td>
                  <td data-label="金额">{typeof record.amountRaw === "number" && Number.isSafeInteger(record.amountRaw) ? `${amountFormat.format(record.amountRaw / 10000)} U` : "—"}</td>
                  <td data-label="订单状态"><span className="lumen-purchase-status" data-status={record.status}>{statuses[record.status] || "待确认"}</span></td>
                  <td data-label="交易时间"><time dateTime={record.createdAt}>{Number.isFinite(Date.parse(record.createdAt)) ? dateFormat.format(new Date(record.createdAt)) : "—"}</time></td>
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
          <p className="lumen-purchase-message">此分类暂无购买记录。</p>
        )}
        {nextCursor && !error && !loading && (
          <div className="lumen-purchase-more">
            <button type="button" className="lumen-purchase-secondary" onClick={loadMore}>加载更多</button>
          </div>
        )}
      </div>
    </section>
  );
}
