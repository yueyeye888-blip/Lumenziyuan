import { fault } from './wallet.mjs';

// Independent of checkout. The viewer comes from the authenticated host session.
export function createTgxFavorites({ db, supplier, readBody }) {
  db.exec(`CREATE TABLE IF NOT EXISTS tgx_favorites (
    user_id TEXT NOT NULL,
    code TEXT NOT NULL,
    PRIMARY KEY(user_id, code)
  ) WITHOUT ROWID`);
  const list = db.prepare('SELECT code FROM tgx_favorites WHERE user_id = ?');
  const save = db.prepare('INSERT OR IGNORE INTO tgx_favorites (user_id,code) VALUES (?,?)');
  const remove = db.prepare('DELETE FROM tgx_favorites WHERE user_id = ? AND code = ?');

  function account(user) {
    if (!user?.id) throw fault(401, '请登录后查看收藏。');
    return user.id;
  }

  function codes(user) {
    return list.all(account(user)).map(row => row.code);
  }

  async function handle(req, user) {
    const id = account(user);
    if (req.method === 'GET') return { codes: codes(user) };
    if (req.method !== 'POST') throw fault(405, '请求方式不支持。');
    let input;
    try {
      input = JSON.parse((await readBody(req, 1024)).toString('utf8'));
    } catch {
      throw fault(400, '收藏请求无效。');
    }
    const { code, favorite } = input ?? {};
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(code) || typeof favorite !== 'boolean') {
      throw fault(400, '请指定商品和收藏状态。');
    }
    if (favorite) {
      if (!supplier.enabled) throw fault(503, '商品目录暂不可用。');
      const catalog = await supplier.getCatalog(false);
      if (!catalog.byCode.has(code)) throw fault(404, '商品已下架。');
      save.run(id, code);
    } else {
      // Delisted products can still be removed, even if the supplier is offline.
      remove.run(id, code);
    }
    return { codes: codes(user) };
  }

  // Partition before pagination. Keep the supplier's order within both buckets
  // and never reorder the supplier's shared catalog for another viewer.
  function select(user, filtered, only, byCode) {
    const favoriteCodes = codes(user);
    const saved = new Set(favoriteCodes);
    const first = [], rest = [];
    if (saved.size) {
      for (const item of filtered) {
        if (saved.has(item.code)) first.push(item);
        else if (!only) rest.push(item);
      }
    }
    return {
      items: only ? first : saved.size ? first.concat(rest) : filtered,
      favoriteCodes,
      unavailable: only ? favoriteCodes.filter(code => !byCode.has(code)) : [],
    };
  }

  return { handle, select };
}
