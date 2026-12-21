'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {DatabaseSync} = require('node:sqlite');
const {createCatalogServer, seed} = require('./server.cjs');
const {index, search} = require('./public/search.js');

test('手动收藏仓库归入 GitHub，保留真实来源，网站和非仓库页面独立', () => {
  const repo={url:'https://github.com/goking81/toolstack-web',fromStars:false,name:'ToolStack',purpose:'灵感资源',tags:[]};
  const synced={...repo,url:'https://github.com/example/demo',fromStars:true};
  const sites=['https://toolstack.learnbox.cc/','https://github.com/goking81','https://github.com/topics/tools',
    'https://github.com/settings/profile','https://github.com.example.org/foo/bar'].map(url=>({...repo,url}));
  const entries=index([repo,synced,...sites]);
  assert.deepEqual(search(entries,{source:'stars',purpose:'灵感资源',query:'toolstack-web'}),[repo]);
  assert.deepEqual(search(entries,{source:'stars'}),[repo,synced]);
  assert.deepEqual(search(entries,{source:'sites'}),sites);
  assert.equal(repo.fromStars,false);
  assert.equal(search(entries).length,sites.length+2);
  assert.equal(search(index([{...repo,url:repo.url+'/?tab=readme#top'}]),{source:'stars'}).length,1);
});

test('按域名和粘贴的网址查找网站收藏，保持 Stars 隔离', () => {
  const site={url:'https://www.caojuege.com/',tags:[]};
  const entries=index([site]);
  for (const query of ['caojuege.com','https://caojuege.com/']) {
    assert.deepEqual(search(entries,{source:'sites',query}),[site]);
    assert.deepEqual(search(entries,{source:'stars',query}),[]);
  }
});

test('匿名索引、截图权限与全量搜索', async t => {
  const db = new DatabaseSync(':memory:');
  seed(db);
  const server = createCatalogServer(db).listen(0, '127.0.0.1');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    await closed;
    db.close();
  });
  await once(server, 'listening');
  const get = (path, options) => fetch(`http://127.0.0.1:${server.address().port}${path}`, options);
  const response = await get('/api/resources');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const payload = await response.text();
  const {resources} = JSON.parse(payload);
  assert.equal(resources.length, 5000);
  assert.ok(!/仅私有|仅回收站|验收用私有资源|验收用回收站资源/.test(payload));
  const keys = ['id','name','description','url','purpose','form','tags','created','stars','screenshot'].sort();
  assert.ok(resources.every(r => r.id <= 5000 && Object.keys(r).sort().join() === keys.join()));
  const idx = index(resources);
  assert.equal(search(idx, {query:'示例 4999'})[0].id, 4999);
  assert.equal(search(idx, {query:'视频 剪辑',purpose:'声音与视频',form:'桌面应用'})[0].name, '剪映');
  assert.equal(search(idx, {query:'github',purpose:'编程开发',form:'网站'})[0].name, 'GitHub');
  assert.equal(search(idx, {query:'xxyy-no-match'}).length, 0);
  const stars = search(idx, {sort:'stars'});
  assert.ok(stars.every((r,i) => !i || stars[i-1].stars >= r.stars));
  assert.equal((await get('/screenshots/1')).headers.get('content-type'), 'image/jpeg');
  for (const path of ['/screenshots/5001','/screenshots/5002','/fixtures/demo.cjs','/fixtures/screenshots/notion.jpg','/catalog.sqlite','/server.cjs']) {
    assert.equal((await get(path)).status, 404, path);
  }
  assert.equal((await get('/api/resources', {method:'POST'})).status, 405);
  assert.equal((await get('/api/admin/resources')).status, 401);
  assert.equal((await get('/api/admin/screenshots/5001')).status, 401);
  assert.match(await (await get('/admin')).text(), /正在读取管理状态/);
  const checkVisible = async (expected) => {
    const records = (await (await get('/api/resources')).json()).resources;
    assert.equal(records.some(r => r.id === 1), expected);
    assert.equal((await get('/screenshots/1')).status, expected ? 200 : 404);
  };
  db.exec('UPDATE resources SET is_public = 0 WHERE id = 1');
  await checkVisible(false);
  db.exec('UPDATE resources SET is_public = 1, deleted = 1 WHERE id = 1');
  await checkVisible(false);
  db.exec('UPDATE resources SET deleted = 0 WHERE id = 1');
  await checkVisible(true);
  db.prepare('UPDATE resources SET url = ? WHERE id = 1').run('javascript:alert(1)');
  const remaining = (await (await get('/api/resources')).json()).resources;
  assert.ok(!remaining.some(r => r.id === 1));
});
