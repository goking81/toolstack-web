'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {request:sendHttp} = require('node:http');
const {mkdtempSync, unlinkSync, rmdirSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {createCatalogServer, seed} = require('./server.cjs');

test('HTTPS 代理仅接受配置的站点和写入来源', async t => {
  const publicOrigin = 'https://toolstack.example';
  const password = 'synthetic-proxy-password';
  const server = createCatalogServer(null, {adminPassword:password, shared:{catalog:async () => []}, publicOrigin});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const login = (host, origin) => new Promise((resolve,reject) => {
    const req = sendHttp({hostname:'127.0.0.1', port:server.address().port, path:'/api/admin/session',
      method:'POST', headers:{Host:host, Origin:origin, 'Content-Type':'application/json'}}, response => {
      response.resume();
      resolve(response);
    });
    req.on('error',reject);
    req.end(JSON.stringify({password}));
  });
  assert.equal((await login('elsewhere.example', publicOrigin)).statusCode, 400);
  assert.equal((await login('toolstack.example', 'http://toolstack.example')).statusCode, 403);
  const allowed = await login('toolstack.example', publicOrigin);
  assert.equal(allowed.statusCode, 200);
  assert.match(allowed.headers['set-cookie'][0], /HttpOnly; Secure; SameSite=Strict/);
});

test('管理权限、事务及重启后持久化', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'toolstack-admin-'));
  const path = join(dir, 'test.sqlite');
  const password = 'synthetic-test-password';
  let db, server, origin, cookie;
  function get(path, authenticated=false) {
    return fetch(origin + path, {headers:authenticated ? {Cookie:cookie} : {}});
  }
  function post(path, value, authenticated=false, requestOrigin=origin) {
    return fetch(origin + path, {
      method:'POST',
      headers:{'Content-Type':'application/json', Origin:requestOrigin, ...(authenticated ? {Cookie:cookie} : {})},
      body:JSON.stringify(value),
    });
  }
  async function close() {
    if (!server) return;
    const closed = once(server, 'close');
    server.close();
    await closed;
    db.close();
    server=null;
  }
  t.after(async () => {
    await close();
    unlinkSync(path);
    rmdirSync(dir);
  });
  async function start() {
    db = new DatabaseSync(path);
    seed(db);
    server = createCatalogServer(db, {adminPassword:password}).listen(0, '127.0.0.1');
    await once(server,'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  async function login() {
    const response = await post('/api/admin/session', {password});
    assert.equal(response.status, 200);
    const header = response.headers.get('set-cookie');
    assert.match(header,/HttpOnly; Secure; SameSite=Strict/);
    cookie = header.split(';')[0];
  }
  async function act(body, status=200) {
    const response = await post('/api/admin/actions', body, true);
    assert.equal(response.status, status, JSON.stringify(body) + '：' + await response.text());
  }
  const snapshot = async () => {
    const response = await get('/api/admin/resources',true);
    assert.equal(response.status, 200);
    return response.json();
  };
  const isPublic = async id => (await (await get('/api/resources')).json()).resources.some(row=>row.id===id);

  await start();
  assert.equal((await get('/api/admin/resources')).status,401);
  assert.equal((await post('/api/admin/actions',{action:'settings',defaultPublic:true})).status,401);
  assert.equal((await post('/api/admin/session',{password:'wrong'})).status,401);
  assert.equal((await post('/api/admin/session',{password},false,'https://example.test')).status,403);
  await login();
  assert.equal((await get('/api/admin/screenshots/5001',true)).status,200);
  assert.equal((await get('/screenshots/5001')).status,404);
  assert.equal((await post('/api/admin/actions',{action:'settings',defaultPublic:true},true,'https://example.test')).status,403);

  const resource = {action:'resource', id:null, name:'持久化验收', description:'一句话简介。', url:'https://example.test/',
    purpose:'办公效率', form:'网站', tags:'工程, 工程', public:false};
  await act({...resource,url:'javascript:alert(1)'},422);
  await act({...resource,purpose:'未知用途'},409);
  await act(resource);
  const row = (await snapshot()).resources.find(r=>r.name===resource.name);
  assert.deepEqual(row.tags,['工程']);
  assert.ok(!(await isPublic(row.id)));
  await act({...resource,id:row.id,description:'编辑保存后的简介。',public:true});
  assert.ok(await isPublic(row.id));
  await act({action:'bulk',operation:'private',ids:[row.id, 999999]},409);
  assert.ok(await isPublic(row.id));
  await act({action:'bulk',operation:'private',ids:[1, row.id]});
  assert.ok(!(await isPublic(row.id)));
  assert.equal((await get('/screenshots/1')).status,404);
  await act({action:'bulk',operation:'public',ids:[1, row.id]});
  assert.equal((await get('/screenshots/1')).status,200);

  await act({action:'taxonomy',operation:'add',kind:'purpose',name:'  开发验收  '});
  await act({action:'taxonomy',operation:'add',kind:'purpose',name:'开发验收'},409);
  await act({action:'bulk',operation:'category',ids:[row.id],purpose:'开发验收',form:''});
  const before = await snapshot();
  const purpose = before.taxonomy.find(r=>r.name==='开发验收');
  const tag = before.taxonomy.find(r=>r.name==='工程');
  await act({action:'taxonomy',operation:'delete',id:purpose.id},409);
  await act({action:'taxonomy',operation:'rename',id:purpose.id,name:'新用途'});
  await act({action:'taxonomy',operation:'rename',id:tag.id,name:'新标签'});
  assert.deepEqual((await snapshot()).resources.find(r=>r.id===row.id).tags,['新标签']);
  await act({action:'taxonomy',operation:'delete',id:tag.id});
  await act({action:'bulk',operation:'trash',ids:[row.id]});
  assert.ok(!(await isPublic(row.id)));
  await act({action:'bulk',operation:'restore',ids:[row.id]});
  assert.ok(await isPublic(row.id));
  await act({action:'blocklist',operation:'add',domain:'https://block.test/'},422);
  await act({action:'blocklist',operation:'add',domain:'BLOCK.test'});
  await act({action:'blocklist',operation:'add',domain:'block.test'},409);
  await act({action:'settings',defaultPublic:true});

  await close();
  await start();
  assert.equal((await get('/api/admin/resources',true)).status,401,'重启使旧会话失效');
  await login();
  const saved = await snapshot();
  const persisted = saved.resources.find(r=>r.id===row.id);
  assert.equal(persisted.description,'编辑保存后的简介。');
  assert.equal(persisted.purpose,'新用途');
  assert.deepEqual(persisted.tags,[]);
  assert.ok(persisted.public && !persisted.deleted);
  assert.equal(saved.defaultPublic,true);
  assert.ok(saved.blocklist.includes('block.test'));
  await act({action:'blocklist',operation:'remove',domain:'block.test'});
  assert.ok(!(await snapshot()).blocklist.includes('block.test'));
  assert.equal((await post('/api/admin/logout',{},true)).status,200);
  assert.equal((await get('/api/admin/resources',true)).status,401,'退出撤销原会话');
});
