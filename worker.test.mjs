import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';

const origin = 'https://tools.example';
const email = 'review@tools.example';
const env = {
  TOOLSTACK_PUBLIC_ORIGIN:origin, TOOLSTACK_SUPABASE_URL:'https://data.example',
  TOOLSTACK_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test', TOOLSTACK_REVIEW_EMAIL:email,
  LOGIN_LIMIT:{limit:async () => ({success:true})},
  ASSETS:{fetch:req => new Response(new URL(req.url).pathname + (req.headers.has('cookie') ? ' cookie' : ''))},
};
function call(path, {body, cookie, source=origin, method, bindings=env}={}) {
  const headers = {'Content-Type':'application/json', Origin:source};
  if (cookie) headers.Cookie = cookie;
  return worker.fetch(new Request(new URL(path, origin), {
    method:method ?? (body === undefined ? 'GET' : 'POST'), headers, body:JSON.stringify(body),
  }), bindings);
}

test('正式站只读公开目录，截图不缓存，静态资源不接收会话', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.Authorization, undefined);
    if (url.pathname.endsWith('shared_screenshot')) return Response.json(null);
    return Response.json([{id:5, url:'https://docs.example', purpose:'办公效率', form:'网站', hasScreenshot:true},
      {id:6, url:'javascript:void(0)'}]);
  });
  const cookie = '__Host-toolstack=a.b.c';
  assert.equal(await (await call('/', {cookie})).text(), '/index.html');
  assert.equal(await (await call('/admin')).text(), '/admin.html');
  const res = await call('/api/resources', {cookie});
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await res.json(), {preview:false, purposes:['办公效率'], forms:['网站'],
    resources:[{id:5,url:'https://docs.example/',purpose:'办公效率',form:'网站',screenshot:'/shared/screenshots/5'}]});
  assert.equal((await call('/shared/screenshots/5')).status, 404);
  assert.equal((await call('/api/admin/shared/screenshots/5')).status, 401);
  assert.equal(upstream.mock.callCount(), 2);
  upstream.mock.mockImplementation(() => Response.redirect('https://other.example/'));
  assert.equal((await call('/api/resources')).status, 502);
});

test('后台限制来源、大小和登录频率，退出后原会话立即失效', async t => {
  let active = true;
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname === '/auth/v1/token') {
      assert.deepEqual(JSON.parse(options.body), {email,password:'fixture'});
      return Response.json({access_token:'a.b.c',expires_in:3600});
    }
    assert.equal(options.headers.Authorization, 'Bearer a.b.c');
    if (url.pathname === '/auth/v1/user') return active ? Response.json({email}) : new Response(null, {status:403});
    if (url.pathname === '/auth/v1/logout') {
      assert.equal(url.searchParams.get('scope'), 'local');
      active = false;
      return new Response(null, {status:204});
    }
    if (url.pathname.endsWith('library_state')) return Response.json({resources:[]});
    if (url.pathname.endsWith('review_state')) return Response.json({jobs:[]});
    return new Response(null, {status:404});
  });
  const login = '/api/admin/session', body = {password:'fixture'};
  assert.equal((await call('https://other.example/api/resources')).status, 400);
  assert.equal((await call(login, {source:'https://other.example',body})).status, 403);
  assert.equal((await call(login, {body:'x'.repeat(131073)})).status, 413);
  const limited = {...env, LOGIN_LIMIT:{limit:async () => ({success:false})}};
  assert.equal((await call(login, {bindings:limited,body})).status, 429);
  assert.equal((await call('/api/admin/resources')).status, 401);
  assert.equal(upstream.mock.callCount(), 0);
  const response = await call(login, {body});
  assert.equal(response.status, 200);
  const header = response.headers.get('Set-Cookie');
  assert.match(header, /^__Host-toolstack=a\.b\.c; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=3570$/);
  const cookie = header.split(';')[0];
  assert.equal((await call('/api/admin/resources', {cookie})).status, 200);
  assert.equal((await call('/api/admin/shared?before=0', {cookie})).status, 422);
  assert.equal((await call('/api/admin/actions', {cookie,body:[],source:'https://other.example'})).status, 403);
  const logout = await call('/api/admin/logout', {cookie,body:{}});
  assert.match(logout.headers.get('Set-Cookie'), /Max-Age=0/);
  assert.equal((await call('/api/admin/resources', {cookie})).status, 401);
  assert.equal((await (await call(login, {cookie})).json()).authenticated, false);
});

test('安装请求不要求 Origin，跨站、畸形、超限和非设备凭据会被拒绝', async t => {
  const path='/api/setup/activate', body={code:'x'.repeat(48),password:'1'.repeat(64)};
  const upstream=t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url.pathname,'/auth/v1/verify');
    return Response.json({access_token:'test',user:{email}});
  });
  const limited={...env, LOGIN_LIMIT:{limit:async()=>({success:false})}};
  assert.equal((await call(path,{body,bindings:limited})).status,429);
  assert.equal((await call(path,{body,source:'https://other.example'})).status,403);
  assert.equal((await call(path,{body:{code:body.code}})).status,400);
  assert.equal((await call('/api/admin/devices',{body:{operation:'issue',name:'虚拟设备'}})).status,401);
  assert.equal(upstream.mock.callCount(),0);
  const r=await worker.fetch(new Request(origin+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),env);
  assert.equal(r.status,403);
  assert.equal(r.headers.get('Cache-Control'),'no-store');
  assert.equal(upstream.mock.callCount(),1);
});
