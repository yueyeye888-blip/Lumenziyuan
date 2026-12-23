// Shared by the resource market, My Favorites and the standalone TGX catalog.
const endpoint = '/api/commerce/tgx/';
const tr = (zh, en) => (window.LumenLocale?.language || document.documentElement.lang).startsWith('zh') ? zh : en;
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
function button(className, text, click) {
  const control = el('button', className, text);
  control.type = 'button';
  control.addEventListener('click', click);
  return control;
}
function localized(node, zh, en) {
  node.dataset.lumenNoTranslate = '';
  node.dataset.tgxZh = zh;
  node.dataset.tgxEn = en;
  node.textContent = tr(zh, en);
  return node;
}

export function createTgxProducts({ reload, renderCards }) {
  const style = el('link');
  style.rel = 'stylesheet';
  style.href = '/__host/tgx/products.css';
  document.head.append(style);

  let favorites = new Set();
  let revision = 0;
  let currentShelf;
  let writes = Promise.resolve();
  const pending = new Set();
  const controls = new WeakMap();
  const toast = el('div', 'tgxp-toast');
  toast.setAttribute('role', 'status');
  toast.dataset.lumenNoTranslate = '';
  let timer;
  function notify(text) {
    clearTimeout(timer);
    toast.textContent = text;
    (document.querySelector('dialog[open]') || document.body).append(toast);
    timer = setTimeout(() => toast.remove(), 3000);
  }

  function paint(control) {
    const item = controls.get(control);
    if (!item) return;
    const saved = favorites.has(item.code);
    const label = saved ? tr('取消收藏', 'Remove from favorites') : tr('收藏', 'Add to favorites');
    control.title = label;
    control.setAttribute('aria-label', label + ' · ' + item.name);
    control.setAttribute('aria-pressed', String(saved));
    control.disabled = pending.has(item.code);
    const caption = control.querySelector('span');
    if (caption) caption.textContent = saved ? tr('已收藏', 'Saved') : tr('收藏', 'Save');
  }
  function repaint() {
    document.querySelectorAll('[data-tgx-heart]').forEach(paint);
  }
  function sync(codes) {
    if (!Array.isArray(codes)) return;
    favorites = new Set(codes);
    repaint();
    if (renderCards) window.dispatchEvent(new Event('lumen:tgx-favorites'));
  }
  async function refresh() {
    const ticket = revision;
    try {
      const res = await fetch(endpoint + 'favorites', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (ticket === revision && !pending.size) sync(data.codes);
    } catch { /* The next catalog request carries the same favorite codes. */ }
  }
  function toggle(item) {
    const code = item.code;
    if (pending.has(code)) return;
    const favorite = !favorites.has(code);
    pending.add(code);
    revision++;
    repaint();
    writes = writes.then(async () => {
      try {
        const res = await fetch(endpoint + 'favorites', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code, favorite }), signal: AbortSignal.timeout(12000),
        });
        const data = await res.json();
        if (!res.ok || !Array.isArray(data.codes)) throw Error();
        sync(data.codes);
        notify(favorite ? tr('已加入我的收藏', 'Added to favorites') : tr('已取消收藏', 'Removed from favorites'));
      } catch {
        notify(tr('未能确认收藏状态，请刷新重试。', 'Could not confirm the change. Refresh and try again.'));
      } finally {
        pending.delete(code);
        revision++;
        repaint();
        if (!pending.size) {
          if (currentShelf) void currentShelf();
          else reload();
        }
      }
    });
  }

  function heart(item, caption = false) {
    const control = button('tgxp-heart' + (caption ? ' tgxp-save' : ''), null, () => toggle(item));
    controls.set(control, item);
    control.dataset.tgxHeart = '';
    control.dataset.lumenNoTranslate = '';
    control.innerHTML = '<svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><path d="M20.7 5.4a5.45 5.45 0 0 0-7.7 0l-1 1-1-1a5.45 5.45 0 0 0-7.7 7.7L12 21.4l8.7-8.3a5.45 5.45 0 0 0 0-7.7Z"/></svg>';
    if (caption) control.append(el('span'));
    paint(control);
    return control;
  }

  function details(item) {
    const dialog = el('dialog', 'tgxp-details');
    dialog.dataset.lumenNoTranslate = '';
    dialog.setAttribute('aria-labelledby', 'tgxp-heading');
    const head = el('header');
    head.append(localized(el('strong'), '商品简介', 'Product details'));
    const close = button('tgxp-close', '×', () => dialog.close());
    close.setAttribute('aria-label', tr('关闭', 'Close'));
    head.append(close);
    const body = el('div', 'tgxp-body');
    body.tabIndex = 0;
    const title = el('h2', '', item.name);
    title.id = 'tgxp-heading';
    const facts = el('div', 'tgxp-facts');
    if (item.categoryName) facts.append(el('span', '', item.categoryName));
    facts.append(item.deliveryWay === 0 ? localized(el('span'), '自动交付', 'Automatic delivery')
      : localized(el('span'), '手动交付', 'Manual delivery'));
    if (item.afterSalesHours > 0) facts.append(localized(el('span'),
      '售后 ' + item.afterSalesHours + ' 小时', item.afterSalesHours + ' h support'));
    if (item.minimum > 1) facts.append(localized(el('span'), '最少 ' + item.minimum + ' 件', 'Min. ' + item.minimum));
    if (item.maximum > 0) facts.append(localized(el('span'), '最多 ' + item.maximum + ' 件', 'Max. ' + item.maximum));
    body.append(title, facts);
    const description = item.description?.trim();
    body.append(description ? el('p', 'tgxp-intro', description) :
      localized(el('p', 'tgxp-intro'), '供应商暂未提供更多简介。', 'No additional description from the supplier.'));
    const specs = item.races?.map(r => r.name).filter(Boolean);
    if (specs?.length) body.append(localized(el('h3'), '规格', 'Variants'), el('p', 'tgxp-options', specs.join(' · ')));
    const footer = el('footer');
    const price = el('div');
    price.append(localized(el('small'), '单价', 'Unit price'),
      el('strong', '', (item.unitPriceRaw / 10000).toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:4}) + ' U'));
    footer.append(price, heart(item, true));
    dialog.append(head, body, footer);
    dialog.addEventListener('close', () => {
      if (dialog.contains(toast)) document.body.append(toast);
      dialog.remove();
    }, { once: true });
    dialog.addEventListener('click', e => {
      if (e.target === dialog) dialog.close();
    });
    document.body.append(dialog);
    dialog.showModal();
  }

  function decorate(card, item) {
    card.classList.add('tgxp-card');
    const top = card.firstElementChild;
    top.append(heart(item));
    const delivery = top.querySelector('.tag-auto, .tag-manual, .badge-auto, .badge-manual');
    if (delivery) {
      if (item.deliveryWay === 0) localized(delivery, '自动发卡', 'Auto delivery');
      else localized(delivery, '手动发货', 'Manual delivery');
    }
    const stock = card.querySelector('.lumen-tgx-card-foot span, .card-sub');
    if (stock) {
      const live = item.dynamicStock || item.stock == null;
      const hours = item.afterSalesHours;
      localized(stock, (live ? '实时库存' : '库存 ' + item.stock) + (hours > 0 ? ' · ' + hours + 'h 售后' : ''),
        (live ? 'Live stock' : 'Stock ' + item.stock) + (hours > 0 ? ' · ' + hours + ' h support' : ''));
    }
    const preview = card.querySelector('p');
    if (!item.description?.trim()) localized(preview, '查看商品规格与交付方式', 'View specifications and delivery details');
    else preview.dataset.lumenNoTranslate = '';
    const more = localized(button('tgxp-more', null, () => details(item)), '查看简介', 'View details');
    more.setAttribute('aria-haspopup', 'dialog');
    card.lastElementChild.before(more);
    card.addEventListener('click', event => {
      if (event.target.closest('button,a,input,select,textarea')) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && card.contains(selection.anchorNode)) return;
      details(item);
    });
  }

  // Existing checkout retains its own form, inventory lookup and confirmation.
  function checkout(item, description) {
    const parent = description.parentElement;
    parent.querySelector('.tgxp-checkout')?.remove();
    const row = el('div', 'tgxp-checkout');
    row.append(localized(el('strong'), '商品简介', 'Product details'), heart(item, true));
    description.before(row);
    description.removeAttribute('data-tgx-zh');
    description.removeAttribute('data-tgx-en');
    description.dataset.lumenNoTranslate = '';
    if (item.description?.trim()) description.textContent = item.description.trim();
    else localized(description, '供应商暂未提供更多简介。', 'No additional description from the supplier.');
    description.scrollTop = 0;
  }

  function mount(host) {
    let page = 1, controller;
    const status = el('div', 'tgxp-status');
    status.setAttribute('role', 'status');
    const grid = el('div', 'lumen-tgx-grid');
    const removed = el('div', 'tgxp-unavailable');
    const pager = el('div', 'tgxp-pages');
    const prev = localized(button('', null, () => { page--; void load(); }), '上一页', 'Previous');
    const next = localized(button('', null, () => { page++; void load(); }), '下一页', 'Next');
    const pageLabel = el('span');
    pager.append(prev, pageLabel, next);
    pager.hidden = true;
    host.replaceChildren(status, grid, removed, pager);
    async function load() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      prev.disabled = next.disabled = true;
      status.replaceChildren(localized(el('span'), '正在读取收藏…', 'Loading favorites…'));
      const ticket = revision;
      try {
        const res = await fetch(endpoint + 'catalog?favorites=1&limit=24&page=' + page, { signal, cache: 'no-store' });
        const data = await res.json();
        if (signal.aborted) return;
        if (!res.ok || !data.connected || !Array.isArray(data.favoriteCodes)) throw Error();
        if (ticket === revision && !pending.size) sync(data.favoriteCodes);
        page = data.page;
        status.replaceChildren();
        grid.replaceChildren();
        removed.replaceChildren();
        if (data.items.length) renderCards(grid, data);
        if (!data.favoriteCodes.length) {
          status.append(localized(el('span'), '还没有收藏 TGX 商品，点击商品上的爱心即可收藏。',
            'No saved TGX products yet. Select the heart on a product to save it here.'));
        }
        if (page === 1) for (const code of data.unavailable || []) {
          const row = el('div');
          row.append(localized(el('span'), '商品已下架 · ' + code, 'Unavailable · ' + code), heart({ code, name: code }, true));
          removed.append(row);
        }
        pager.hidden = data.totalPages <= 1;
        pageLabel.textContent = page + ' / ' + data.totalPages;
        prev.disabled = page <= 1;
        next.disabled = page >= data.totalPages;
      } catch {
        if (signal.aborted) return;
        status.replaceChildren(localized(el('span'), '暂时无法读取收藏。', 'Favorites could not be loaded.'),
          localized(button('', null, load), '重试', 'Retry'));
      }
    }
    currentShelf = load;
    void load();
    return () => {
      controller?.abort();
      currentShelf = null;
      host.replaceChildren();
    };
  }

  window.addEventListener('lumen:locale-change', () => {
    document.querySelectorAll('[data-tgx-zh]').forEach(node => {
      node.textContent = tr(node.dataset.tgxZh, node.dataset.tgxEn);
    });
    document.querySelector('.tgxp-close')?.setAttribute('aria-label', tr('关闭', 'Close'));
    repaint();
  });
  if (renderCards) {
    window.lumenTgxFavorites = { get count() { return favorites.size; }, mount };
    window.dispatchEvent(new Event('lumen:tgx-favorites'));
    void refresh();
  }
  window.addEventListener('pageshow', event => {
    if (event.persisted) currentShelf ? void currentShelf() : void refresh();
  });
  return {
    decorate, checkout,
    get revision() { return revision; },
    catalog(data, ticket) {
      if (ticket === revision && !pending.size) sync(data.favoriteCodes);
    },
  };
}
