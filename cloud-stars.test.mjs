import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readPublicStars, syncCloudStars} from './cloud-stars.mjs';
import worker from './worker.mjs';

const device = {email:'win-' + '0'.repeat(36) + '@toolstack.example',password:'1'.repeat(64),login:'example'};
const env = {TOOLSTACK_SUPABASE_URL:'https://data.example',TOOLSTACK_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test',
  TOOLSTACK_STARS:JSON.stringify(device)};
const row = n => ({private:false,full_name:'Project/Repo-'+n,stargazers_count:n});
const page = Array.from({length:100},(_,n)=>row(n));
function upstream(t, github, status='claimed') {
  const batches = [], calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options)=>{
    const {hostname, pathname, searchParams} = new URL(url);
    assert.equal(options.redirect, 'manual');
    if (hostname==='api.github.com') {
      assert.equal(pathname,'/users/example/starred');
      assert.equal(searchParams.get('per_page'),'100');
      assert(!options.headers.Authorization && !options.headers.apikey);
      return github(Number(searchParams.get('page')));
    }
    assert.equal(hostname,'data.example');
    const action = pathname.split('/').at(-1);
    calls.push(action);
    const body = JSON.parse(options.body);
    if (action==='token') {
      assert.equal(body.email,device.email);
      assert.equal(body.password,device.password);
      return Response.json({access_token:'session',expires_in:3600});
    }
    assert.equal(options.headers.Authorization,'Bearer session');
    if (action==='toolstack_claim_stars') {
      assert.deepEqual(body,{p_login:'example'});
      return Response.json({status,token:'lock'});
    }
    if (action==='logout') return new Response(null,{status:204});
    assert.equal(action,'toolstack_finish_stars');
    assert.equal(body.p_token,'lock');
    batches.push(body);
    return Response.json({status:body.p_items?'completed':'failed',scanned:body.p_items?.length,queued:0});
  });
  return {batches,calls};
}

test('云端定时入口只同步公开仓库，翻页去重后一次交给共享队列',async t=>{
  const {batches,calls}=upstream(t,n=>Response.json(n===1?page:[row(0),row(101),{private:true}]));
  await worker.scheduled({},env);
  assert.deepEqual(calls,['token','toolstack_claim_stars','toolstack_finish_stars','logout']);
  assert.equal(batches[0].p_items.length,101);
  assert.deepEqual(batches[0].p_items.at(-1),{url:'https://github.com/project/repo-101',stars:101});
  assert.equal(batches[0].p_interval,60);
});
test('没有授权不执行，桌面正在同步时不发 GitHub 请求',async t=>{
  const {calls}=upstream(t,()=>assert.fail(),'idle');
  await worker.scheduled({},{});
  assert.equal(calls.length,0);
  await worker.scheduled({},env);
  assert.deepEqual(calls,['token','toolstack_claim_stars','logout']);
});
test('第二页限流放弃整批，释放共享锁并保留重试间隔',async t=>{
  const {batches,calls}=upstream(t,n=>n===1?Response.json(page):new Response(null,{status:429,headers:{'retry-after':'2400'}}));
  await assert.rejects(syncCloudStars(env),/HTTP 429/);
  assert.equal(batches[0].p_items,null);
  assert.equal(batches[0].p_retry_seconds,2400);
  assert.equal(calls.at(-1),'logout');
});
test('严格限制路径、星数与目标，遇到异常数据不入队',async t=>{
  const {batches}=upstream(t,()=>Response.json([{...row(2),full_name:'x/..'}]));
  await assert.rejects(readPublicStars('a/b'),/用户名/);
  await assert.rejects(syncCloudStars(env),/仓库数据/);
  assert.equal(batches[0].p_items,null);
});
test('最多读取最近 500 项',async t=>{
  upstream(t,n=>Response.json(page.map((_,i)=>row((n-1)*100+i))));
  assert.equal((await readPublicStars('example')).length,500);
});
