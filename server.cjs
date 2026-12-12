'use strict';
const {createServer} = require('node:http');
const {readFile} = require('node:fs/promises');
const {join} = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {data, screenshots, purposes, forms} = require('./fixtures/demo.cjs');
const {createAdminStore, safeUrl, invalid} = require('./admin-store.cjs');
const {createAdminAuth, readJson} = require('./admin-auth.cjs');
const {sharedCatalog} = require('./shared-catalog.cjs');

const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=UTF-8']],
  ['/admin', ['admin.html', 'text/html; charset=UTF-8']],
  ['/admin.js', ['admin.js', 'text/javascript; charset=UTF-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=UTF-8']],
  ['/search.js', ['search.js', 'text/javascript; charset=UTF-8']],
  ['/style.css', ['style.css', 'text/css; charset=UTF-8']],
  ['/assets/pixel-toast.svg', ['assets/pixel-toast.svg', 'image/svg+xml']],
  ['/assets/fonts/fusion-pixel-12px-zh_hans.woff2', ['assets/fonts/fusion-pixel-12px-zh_hans.woff2', 'font/woff2']],
]);
const screenshotFiles = new Set(Object.values(screenshots).map(path => path.split('/').at(-1)));

function seed(db) {
  db.exec('PRAGMA busy_timeout = 2000; BEGIN');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS resources (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL, description TEXT NOT NULL, url TEXT NOT NULL,
        purpose TEXT NOT NULL, form TEXT NOT NULL, tags TEXT NOT NULL,
        created INTEGER NOT NULL, stars INTEGER NOT NULL,
        is_public INTEGER NOT NULL CHECK (is_public IN (0, 1)),
        deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
        screenshot_key TEXT
      );
    `);
    if (db.prepare('SELECT count(*) AS n FROM resources').get().n === 0) {
      const insert = db.prepare(`
        INSERT INTO resources (id, name, description, url, purpose, form, tags, created, stars, is_public, deleted, screenshot_key)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      // 5000 条公开记录用于验收，额外两条验证匿名访问边界。
      const rows = data();
      for (const r of rows) {
        const screenshot = r.id <= 24 ? screenshots[r.url]?.split('/').at(-1) : null;
        insert.run(r.id, r.name, r.description, r.url, r.purpose, r.form, JSON.stringify(r.tags), r.created, r.stars, 1, 0, screenshot ?? null);
      }
      const parent = rows[0];
      insert.run(5001, '验收用私有资源', parent.description, parent.url, '仅私有分类', parent.form, '["仅私有标签"]', parent.created, 0, 0, 0, 'notion.jpg');
      insert.run(5002, '验收用回收站资源', parent.description, parent.url, '仅回收站分类', parent.form, '["仅回收站标签"]', parent.created, 0, 1, 1, 'notion.jpg');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function createCatalogServer(db, {adminPassword, shared, publicOrigin} = {}) {
  const publicSite = publicOrigin ? new URL(publicOrigin) : null;
  if (publicSite && (publicSite.protocol !== 'https:' || publicSite.pathname !== '/' ||
    publicSite.username || publicSite.password || publicSite.search || publicSite.hash || !shared)) {
    throw new Error('公开站点需要 HTTPS 根地址和共享资源库配置。');
  }
  const store = shared ? null : createAdminStore(db);
  const auth = createAdminAuth(adminPassword);
  const visible = 'is_public = 1 AND deleted = 0';
  const catalog = shared ? null : db.prepare(`SELECT id, name, description, url, purpose, form, tags, created, stars, screenshot_key
    FROM resources WHERE ${visible} ORDER BY created DESC, id ASC`);
  const image = shared ? null : db.prepare(`SELECT screenshot_key FROM resources WHERE id = ? AND ${visible}`);
  const server = createServer({requestTimeout:15_000, headersTimeout:10_000}, async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const send = (status, body, type='text/plain; charset=UTF-8') => {
      res.writeHead(status, {'Content-Type':type});
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const json = (status, value) => send(status, JSON.stringify(value), 'application/json; charset=UTF-8');
    const methodNotAllowed = allow => {
      res.setHeader('Allow', allow);
      return send(405, 'Method Not Allowed');
    };
    try {
      const host = publicSite?.host ?? '127.0.0.1:' + server.address().port;
      if (req.headers.host !== host) return send(400, 'Bad Request');
      const origin = publicSite?.origin ?? 'http://' + host;
      const target = new URL(req.url, origin);
      const path = target.pathname;
      const read = req.method === 'GET' || req.method === 'HEAD';
      if (path.startsWith('/api/admin/')) {
        res.setHeader('Cache-Control', 'no-store');
        if (!read && req.headers.origin !== origin) invalid('请求来源无效。', 403);
        if (path === '/api/admin/session' && read) return json(200, {configured:auth.configured, authenticated:auth.valid(req)});
        if (path === '/api/admin/session' && req.method === 'POST') {
          await auth.login(req, res);
          return json(200, {authenticated:true});
        }
        if (!auth.valid(req)) invalid('请先登录。', 401);
        if (path === '/api/admin/logout' && req.method === 'POST') {
          auth.logout(req, res);
          return json(200, {ok:true});
        }
        if (path === '/api/admin/resources' && read) {
          return json(200, shared ? await shared.library() : store.state());
        }
        if (shared && path === '/api/admin/shared' && read) {
          const before = target.searchParams.get('before');
          if (before !== null && (!/^\d{1,15}$/.test(before) || Number(before) < 1)) invalid('分页位置无效。');
          return json(200, await shared.state(before === null ? null : Number(before)));
        }
        if (path === '/api/admin/actions' && req.method === 'POST') {
          const input = await readJson(req);
          if (!auth.valid(req)) invalid('登录已失效。', 401);
          if (shared) {
            if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('请求格式无效。');
            await shared.mutate(input);
          } else store.mutate(input);
          return json(200, {ok:true});
        }
        const adminShot = path.match(/^\/api\/admin\/screenshots\/(\d{1,15})$/);
        const sharedAdminShot = path.match(/^\/api\/admin\/shared\/screenshots\/(\d{1,15})$/);
        if (shared && sharedAdminShot && read) {
          const shot = await shared.screenshot(Number(sharedAdminShot[1]), true);
          if (shot) return send(200, shot, 'image/jpeg');
        }
        if (!shared && adminShot && read) {
          const key = store.screenshotKey(Number(adminShot[1]));
          if (screenshotFiles.has(key)) {
            return send(200, await readFile(join(__dirname, 'fixtures', 'screenshots', key)), 'image/jpeg');
          }
        }
        return send(404, 'Not Found');
      }
      if (!read) return methodNotAllowed('GET, HEAD');
      if (path === '/api/resources') {
        res.setHeader('Cache-Control', 'no-store');
        const resources = shared ? (await shared.catalog()).map(({hasScreenshot, ...r}) => ({
          ...r, url:safeUrl(r.url), screenshot:hasScreenshot ? '/shared/screenshots/' + r.id : null,
        })).filter(r => r.url) : catalog.all().map(({id, name, description, url, purpose, form, tags, created, stars, screenshot_key}) => ({
          id, name, description, url:safeUrl(url), purpose, form, tags:JSON.parse(tags), created, stars,
          screenshot:screenshotFiles.has(screenshot_key) ? `/screenshots/${id}` : null,
        })).filter(r => r.url);
        const ordered = (field, defaultOrder) => {
          const found = new Set(resources.map(r => r[field]));
          return [...defaultOrder.filter(value => found.delete(value)), ...found];
        };
        return send(200, JSON.stringify({
          preview:!shared, resources, purposes:ordered('purpose', purposes), forms:ordered('form', forms),
        }), 'application/json; charset=UTF-8');
      }
      const publicSharedShot = path.match(/^\/shared\/screenshots\/(\d{1,15})$/);
      if (shared && publicSharedShot) {
        res.setHeader('Cache-Control', 'no-store');
        const shot = await shared.screenshot(Number(publicSharedShot[1]), false);
        if (shot) return send(200, shot, 'image/jpeg');
      }
      const shot = path.match(/^\/screenshots\/(\d{1,15})$/);
      if (!shared && shot) {
        res.setHeader('Cache-Control', 'no-store');
        const key = image.get(Number(shot[1]))?.screenshot_key;
        if (screenshotFiles.has(key)) {
          return send(200, await readFile(join(__dirname, 'fixtures', 'screenshots', key)), 'image/jpeg');
        }
      }
      const asset = staticFiles.get(path);
      if (asset) return send(200, await readFile(join(__dirname, 'public', asset[0])), asset[1]);
      return send(404, 'Not Found');
    } catch (error) {
      if (error.status) return json(error.status, {error:error.message});
      console.error('资源库请求失败：', error.code ?? error.name);
      return json(500, {error:'暂时无法处理请求，请重试。'});
    }
  });
  return server;
}

if (require.main === module) {
  const shared = sharedCatalog({
    url:process.env.TOOLSTACK_SUPABASE_URL, key:process.env.TOOLSTACK_SUPABASE_PUBLISHABLE_KEY,
    email:process.env.TOOLSTACK_REVIEW_EMAIL, password:process.env.TOOLSTACK_REVIEW_PASSWORD,
  });
  const db = shared ? null : new DatabaseSync(process.env.TOOLSTACK_DB_PATH ?? join(__dirname, 'catalog.sqlite'));
  if (db) seed(db);
  const server = createCatalogServer(db, {adminPassword:process.env.TOOLSTACK_ADMIN_PASSWORD, shared,
    publicOrigin:process.env.TOOLSTACK_PUBLIC_ORIGIN});
  delete process.env.TOOLSTACK_ADMIN_PASSWORD;
  delete process.env.TOOLSTACK_REVIEW_PASSWORD;
  server.listen(Number(process.env.TOOLSTACK_PORT ?? 8030), '127.0.0.1', () => {
    console.log(`ToolStack 土司 · http://127.0.0.1:${server.address().port}/`);
  });
  server.on('close', () => db?.close());
}
module.exports = {createCatalogServer, seed};
