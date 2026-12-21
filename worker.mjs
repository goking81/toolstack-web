import {syncCloudStars} from './cloud-stars.mjs';
import common from './catalog-common.cjs';
import catalog from './shared-catalog.cjs';

const {invalid, readJson} = common;
const {sharedCatalog} = catalog;
const cookie = (token, age) => '__Host-toolstack=' + token +
  '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + age;
const missing = () => new Response('Not Found', {status:404});

async function route(req, env) {
  const url = new URL(req.url);
  const path = url.pathname;
  const origin = env.TOOLSTACK_PUBLIC_ORIGIN;
  if (url.origin !== origin) {
    if (url.protocol === 'http:' && 'https://' + url.host === origin) {
      return Response.redirect(origin + path + url.search, 308);
    }
    return new Response('Bad Request', {status:400});
  }

  const read = req.method === 'GET' || req.method === 'HEAD';
  const admin = path.startsWith('/api/admin/');
  const activation = path === '/api/setup/activate';
  if (!read && ((!admin && !activation) || req.method !== 'POST')) {
    return new Response('Method Not Allowed', {status:405, headers:{Allow:admin ? 'GET, HEAD, POST' : 'GET, HEAD'}});
  }
  if (!read && (admin || req.headers.has('Origin')) && req.headers.get('Origin') !== origin) invalid('请求来源无效。', 403);
  const connect = reviewerToken => sharedCatalog({
    url:env.TOOLSTACK_SUPABASE_URL, key:env.TOOLSTACK_SUPABASE_PUBLISHABLE_KEY,
    email:env.TOOLSTACK_REVIEW_EMAIL, reviewerToken,
  });
  const body = () => readJson(Object.fromEntries(req.headers), req.body);
  const rateLimit = async action => {
    const key = action + ':' + (req.headers.get('CF-Connecting-IP') || 'local');
    if (!(await env.LOGIN_LIMIT.limit({key})).success) invalid('尝试次数过多，请稍后再试。', 429);
  };
  if (activation && !read) {
    await rateLimit('activate');
    return Response.json(await connect(null).activateDevice(await body()));
  }
  const shot = path.match(/^\/(?:api\/admin\/)?shared\/screenshots\/(\d{1,15})$/);
  if (!admin && !shot) {
    if (path === '/api/resources') return Response.json(await connect(null).catalog());
    if (path.startsWith('/api/')) return missing();
    if (path === '/') url.pathname = '/index.html';
    if (path === '/admin') url.pathname = '/admin.html';
    // 静态文件只来自 public，不向资源绑定转发用户的会话。
    return env.ASSETS.fetch(new Request(url, {method:req.method}));
  }

  const token = admin && req.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-toolstack=([\w-]+\.[\w-]+\.[\w-]+)(?:;|$)/)?.[1];
  const db = connect(token || null);
  if (admin) {
    if (path === '/api/admin/session') {
      if (read) return Response.json({configured:true, authenticated:await db.authenticated()});
      await rateLimit('login');
      const password = (await body())?.password;
      if (typeof password !== 'string' || !password || password.length > 128) invalid('管理员口令不正确。', 401);
      const session = await db.signIn(password);
      await connect(session.token).state(null);
      return Response.json({authenticated:true}, {headers:{'Set-Cookie':cookie(session.token, Math.min(3600, session.ttl))}});
    }
    const valid = await db.authenticated();
    if (path === '/api/admin/logout' && !read) {
      if (valid) await db.signOut();
      return Response.json({ok:true}, {headers:{'Set-Cookie':cookie('', 0)}});
    }
    if (!valid) invalid('请先登录。', 401);
    if (path === '/api/admin/resources' && read) return Response.json({...await db.library(),deviceSetup:true});
    if (path === '/api/admin/devices') {
      if (read) return Response.json(await db.devices());
      await rateLimit('devices');
      return Response.json(await db.manageDevice(await body()));
    }
    if (path === '/api/admin/shared' && read) {
      const before = url.searchParams.get('before');
      if (before !== null && (!/^\d{1,15}$/.test(before) || Number(before) < 1)) invalid('分页位置无效。');
      return Response.json(await db.state(before === null ? null : Number(before)));
    }
    if (path === '/api/admin/actions' && !read) {
      const input = await body();
      if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('请求格式无效。');
      const result = await db.mutate(input);
      return Response.json({ok:true,...result});
    }
  }
  if (shot && read) {
    const image = await db.screenshot(Number(shot[1]), admin);
    if (image) return new Response(image, {headers:{'Content-Type':'image/jpeg'}});
  }
  return missing();
}

export default {
  async scheduled(_event, env) {
    const result = await syncCloudStars(env);
    if (result.status === 'completed') console.log('GitHub Stars', result.scanned, result.queued);
  },
  async fetch(req, env) {
    let result;
    try {
      result = await route(req, env);
    } catch (error) {
      const status = error.status || 500;
      result = Response.json({error:error.status ? error.message : '暂时无法处理请求，请重试。'}, {status});
      if (status === 429) result.headers.set('Retry-After', '60');
    }
    const res = new Response(req.method === 'HEAD' ? null : result.body, result);
    res.headers.set('X-Content-Type-Options', 'nosniff');
    res.headers.set('Referrer-Policy', 'no-referrer');
    res.headers.set('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.headers.set('Strict-Transport-Security', 'max-age=31536000');
    const asset = new URL(req.url).pathname.startsWith('/assets/') && res.ok;
    // 页面保持原样，避免代理注入与本站安全策略冲突的脚本。
    const html = res.headers.get('Content-Type')?.startsWith('text/html');
    res.headers.set('Cache-Control', asset ? 'public, max-age=86400' : html ? 'no-store, no-transform' : 'no-store');
    return res;
  },
};
