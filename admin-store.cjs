'use strict';
const {normalize} = require('./public/search.js');
const {purposes, forms} = require('./fixtures/demo.cjs');

function invalid(message, status=422) {
  throw Object.assign(new Error(message), {status});
}
function text(value, max, label) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    invalid(label + '不能为空，且不能超过 ' + max + ' 个字符。');
  }
  return value.trim();
}
function safeUrl(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
const dimensions = ['purpose', 'form', 'tag'];

function createAdminStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_settings (name TEXT PRIMARY KEY, value INTEGER NOT NULL CHECK (value IN (0,1)));
    CREATE TABLE IF NOT EXISTS taxonomy (
      id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, normalized TEXT NOT NULL,
      UNIQUE (kind, normalized)
    );
    CREATE TABLE IF NOT EXISTS blocklist (domain TEXT PRIMARY KEY);
  `);
  const addTaxon = db.prepare('INSERT OR IGNORE INTO taxonomy (kind, name, normalized) VALUES (?, ?, ?)');
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  transaction(() => {
    // 初次只补齐管理数据，不改变已有资源与可见状态。
    const alreadyInitialized = db.prepare("SELECT 1 FROM admin_settings WHERE name = 'default_public'").get();
    if (alreadyInitialized) return;
    db.exec("INSERT INTO admin_settings VALUES ('default_public', 0)");
    db.exec("INSERT OR IGNORE INTO blocklist VALUES ('example.com')");
    for (const [kind, values] of [['purpose', purposes], ['form', forms]]) {
      for (const name of values) addTaxon.run(kind, name, normalize(name));
    }
    for (const row of db.prepare('SELECT DISTINCT purpose, form, tags FROM resources').all()) {
      addTaxon.run('purpose', row.purpose, normalize(row.purpose));
      addTaxon.run('form', row.form, normalize(row.form));
      for (const name of JSON.parse(row.tags)) addTaxon.run('tag', name, normalize(name));
    }
  });

  const byId = db.prepare('SELECT id, url, deleted, screenshot_key FROM resources WHERE id = ?');
  const byName = db.prepare('SELECT id, name FROM taxonomy WHERE kind = ? AND normalized = ?');
  const taxonById = db.prepare('SELECT id, kind, name FROM taxonomy WHERE id = ?');
  const catalog = db.prepare(`SELECT id, name, description, url, purpose, form, tags, created, stars,
    is_public, deleted, screenshot_key FROM resources ORDER BY created DESC, id ASC`);
  const collection = () => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='collection_events'").get()) return [];
    return db.prepare('SELECT status, title, url, created FROM collection_events ORDER BY id DESC LIMIT 50').all();
  };
  const state = () => ({
    collection:collection(),
    resources:catalog.all().map(({is_public, deleted, screenshot_key, ...r}) => ({
      ...r, tags:JSON.parse(r.tags), public:!!is_public, deleted:!!deleted,
      screenshot:screenshot_key ? '/api/admin/screenshots/' + r.id : null,
    })),
    taxonomy:db.prepare('SELECT id, kind, name FROM taxonomy ORDER BY id').all(),
    blocklist:db.prepare('SELECT domain FROM blocklist ORDER BY domain').all().map(r => r.domain),
    defaultPublic:!!db.prepare("SELECT value FROM admin_settings WHERE name = 'default_public'").get().value,
  });
  const exactTaxon = (kind, value) => {
    const name = text(value, 24, kind === 'purpose' ? '用途' : '形态');
    const row = byName.get(kind, normalize(name));
    if (!row) invalid('分类已更改，请刷新后重新选择。', 409);
    return row.name;
  };
  function resourceIds(ids, trashed) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 5000 || !ids.every(id => Number.isSafeInteger(id) && id > 0)) {
      invalid('请选择有效资源。');
    }
    const unique = [...new Set(ids)];
    for (const id of unique) {
      const r = byId.get(id);
      if (!r || !!r.deleted !== trashed) invalid('资源状态已更改，请刷新后重试。', 409);
    }
    return unique;
  }
  function saveResource(input) {
    const name = text(input.name, 100, '名称');
    const description = text(input.description, 160, '简介');
    const url = safeUrl(text(input.url, 2048, '链接'));
    if (!url) invalid('请输入不含登录信息的 HTTP 或 HTTPS 链接。');
    const purpose = exactTaxon('purpose', input.purpose);
    const form = exactTaxon('form', input.form);
    if (typeof input.public !== 'boolean') invalid('请选择公开状态。');
    if (typeof input.tags !== 'string' || input.tags.length > 180) invalid('标签用逗号分隔，总长度最多 180 字。');
    const tags = new Set();
    for (const part of input.tags.split(/[,，]/).filter(part => part.trim())) {
      const tag = text(part, 24, '单个标签');
      addTaxon.run('tag', tag, normalize(tag));
      tags.add(byName.get('tag', normalize(tag)).name);
    }
    if (input.id === null) {
      db.prepare(`INSERT INTO resources (name, description, url, purpose, form, tags, created, stars, is_public)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`).run(name, description, url, purpose, form, JSON.stringify([...tags]), Date.now(), Number(input.public));
    } else {
      const [id] = resourceIds([input.id], false);
      const old = byId.get(id);
      const keepShot = safeUrl(old.url) === url && input.clearScreenshot !== true;
      db.prepare(`UPDATE resources SET name = ?, description = ?, url = ?, purpose = ?, form = ?, tags = ?,
        is_public = ?, screenshot_key = ? WHERE id = ?`)
        .run(name, description, url, purpose, form, JSON.stringify([...tags]), Number(input.public), keepShot ? old.screenshot_key : null, id);
    }
  }
  function bulk(input) {
    const ids = resourceIds(input.ids, input.operation === 'restore');
    let apply;
    if (input.operation === 'public' || input.operation === 'private') {
      const update = db.prepare('UPDATE resources SET is_public = ? WHERE id = ?');
      apply = id => update.run(Number(input.operation === 'public'), id);
    } else if (input.operation === 'trash' || input.operation === 'restore') {
      const update = db.prepare('UPDATE resources SET deleted = ? WHERE id = ?');
      apply = id => update.run(Number(input.operation === 'trash'), id);
    } else if (input.operation === 'category') {
      const purpose = input.purpose === '' ? null : exactTaxon('purpose', input.purpose);
      const form = input.form === '' ? null : exactTaxon('form', input.form);
      if (!purpose && !form) invalid('请至少选择一种分类。');
      const update = db.prepare('UPDATE resources SET purpose = coalesce(?, purpose), form = coalesce(?, form) WHERE id = ?');
      apply = id => update.run(purpose, form, id);
    } else invalid('不支持的批量操作。');
    ids.forEach(apply);
  }
  function taxonomy(input) {
    if (input.operation === 'add') {
      if (!dimensions.includes(input.kind)) invalid('分类类型无效。');
      const name = text(input.name, 24, '名称');
      if (!addTaxon.run(input.kind, name, normalize(name)).changes) invalid('名称已存在。', 409);
      return;
    }
    if (!Number.isSafeInteger(input.id)) invalid('分类无效。');
    const row = taxonById.get(input.id);
    if (!row) invalid('分类已更改，请刷新后重试。', 409);
    const rename = input.operation === 'rename';
    if (!rename && input.operation !== 'delete') invalid('操作无效。');
    const name = rename ? text(input.name, 24, '名称') : null;
    if (rename) {
      const collision = byName.get(row.kind, normalize(name));
      if (collision && collision.id !== row.id) invalid('名称已存在。', 409);
    }
    if (row.kind === 'tag') {
      const update = db.prepare('UPDATE resources SET tags = ? WHERE id = ?');
      for (const r of db.prepare(`SELECT id, tags FROM resources
        WHERE EXISTS (SELECT 1 FROM json_each(resources.tags) WHERE value = ?)`).all(row.name)) {
        const previous = JSON.parse(r.tags);
        const next = rename ? previous.map(tag => tag === row.name ? name : tag) : previous.filter(tag => tag !== row.name);
        update.run(JSON.stringify(next), r.id);
      }
    } else {
      // 列名只由数据库中的两种正式分类选出，值仍使用绑定参数。
      const col = row.kind === 'purpose' ? 'purpose' : 'form';
      if (rename) db.prepare(`UPDATE resources SET ${col} = ? WHERE ${col} = ?`).run(name, row.name);
      else if (db.prepare(`SELECT 1 FROM resources WHERE ${col} = ? LIMIT 1`).get(row.name)) {
        invalid('该分类仍被资源使用，请先转移资源。', 409);
      }
    }
    if (rename) db.prepare('UPDATE taxonomy SET name = ?, normalized = ? WHERE id = ?').run(name, normalize(name), row.id);
    else db.prepare('DELETE FROM taxonomy WHERE id = ?').run(row.id);
  }
  function host(value) {
    const input = text(value, 253, '域名').toLowerCase();
    // 黑名单接收完整域名，不接受 URL、端口或通配符。
    const labels = input.split('.');
    if (labels.length < 2 || !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
      invalid('请输入域名，例如 example.com。');
    }
    return input;
  }
  function mutate(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('请求格式无效。');
    transaction(() => {
      switch (input.action) {
        case 'resource': return saveResource(input);
        case 'bulk': return bulk(input);
        case 'taxonomy': return taxonomy(input);
        case 'settings':
          if (typeof input.defaultPublic !== 'boolean') invalid('设置无效。');
          return db.prepare("UPDATE admin_settings SET value = ? WHERE name = 'default_public'").run(Number(input.defaultPublic));
        case 'blocklist': {
          const domain = host(input.domain);
          if (input.operation === 'remove') return db.prepare('DELETE FROM blocklist WHERE domain = ?').run(domain);
          if (input.operation !== 'add') invalid('操作无效。');
          if (!db.prepare('INSERT OR IGNORE INTO blocklist (domain) VALUES (?)').run(domain).changes) invalid('这个域名已在名单内。', 409);
          return;
        }
        default: invalid('未知操作。');
      }
    });
  }
  return {state, mutate, screenshotKey:id => byId.get(id)?.screenshot_key};
}
module.exports = {createAdminStore, safeUrl, invalid};
