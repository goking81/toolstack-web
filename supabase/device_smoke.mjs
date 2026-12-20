// 使用隔离的 Auth 与 PostgREST。只替换 Supabase 网关、Deno 环境和限流绑定。
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {issueDevice} from './functions/issue-device/index.ts';
import worker from '../worker.mjs';

const config = JSON.parse(await new Response(process.stdin).text());
const site = 'https://tools.example', project='https://db.example';
const env = {TOOLSTACK_PUBLIC_ORIGIN:site, TOOLSTACK_SUPABASE_URL:project,
  TOOLSTACK_SUPABASE_PUBLISHABLE_KEY:config.key, TOOLSTACK_REVIEW_EMAIL:config.reviewer,
  LOGIN_LIMIT:{limit:async()=>({success:true})}};
const secrets = {SUPABASE_URL:project, SUPABASE_PUBLISHABLE_KEYS:JSON.stringify({default:config.key}),
  SUPABASE_SECRET_KEYS:JSON.stringify({default:config.service})};
globalThis.Deno = {env:{get:k=>secrets[k]}};
const native = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const req = new Request(url,options);
  if (config.installerOnly && new URL(req.url).origin==='https://api.github.com') {
    assert.equal(new URL(req.url).pathname, '/users/fixture/starred');
    assert.equal(req.headers.has('Authorization'), false);
    return Response.json([{full_name:'fixture/only',private:false,stargazers_count:42},{private:true}]);
  }
  assert.equal(new URL(req.url).origin,project);
  const path=req.url.slice(project.length);
  if (path==='/functions/v1/issue-device') return issueDevice(req);
  const auth=path.startsWith('/auth/v1/');
  const access=req.headers.get('apikey');
  if (access===config.service) {
    assert.equal(path,'/auth/v1/admin/generate_link');
    req.headers.set('Authorization','Bearer '+access);
  } else assert.equal(access,config.key);
  const target = (auth?config.auth:config.rest)+path.slice(8);
  return native(target,{...options,headers:req.headers});
};
const call=(path,body,cookie)=>worker.fetch(new Request(site+path,{
  method:body?'POST':'GET',headers:{Origin:site,'Content-Type':'application/json',Cookie:cookie??''},
  body:body ? JSON.stringify(body) : undefined,
}),env);
const credentials=(email,password)=>fetch(project+'/auth/v1/token?grant_type=password',{
  method:'POST',headers:{apikey:config.key,'Content-Type':'application/json'},body:JSON.stringify({email,password}),
});
const devices='/api/admin/devices', activate='/api/setup/activate';
assert.equal((await call(devices)).status,401);
const login=await call('/api/admin/session',{password:config.password});
assert.equal(login.status,200);
const cookie=login.headers.get('Set-Cookie').split(';')[0];
const old=await (await call(devices,null,cookie)).json();
assert.equal(old.length,2);
const issued=await call(devices,{operation:'issue',name:'设备联调'},cookie);
assert.equal(issued.status,200);
const {code}=await issued.json();
assert.equal((await call(devices,{operation:'issue',name:'设备联调'},cookie)).status,409);
let password,identity;
const mode=process.env.TOOLSTACK_TEST_INSTALLER;
if (mode) {
  // Windows 向导使用同一套 Worker、Auth 和数据库，通过临时回环服务测试兑换。
  const bridge=createServer(async(req,res)=>{
    if (req.url!==activate || req.method!=='POST' || identity) return res.writeHead(403).end();
    const body=await new Response(req).json();
    if (body.code!==code) return res.writeHead(401).end();
    password=body.password;
    const accepted=await call(activate,body);
    if (!accepted.ok) return res.writeHead(accepted.status).end();
    identity=await accepted.json();
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({...identity,url:config.url}));
  }).listen(0,'127.0.0.1');
  await once(bridge,'listening');
  try {
    const script=fileURLToPath(new URL('../collector/setup.test.ps1',import.meta.url));
    const child=spawn('pwsh.exe',['-NoProfile','-File',script,'-Port',String(bridge.address().port),
      '-InstallRoot',config.install,'-Mode',mode],{stdio:['pipe','inherit','inherit'],windowsHide:true});
    child.stdin.end(code+'\n');
    assert.equal((await once(child,'exit'))[0],0);
  } finally { bridge.close(); }
} else {
  password=randomBytes(32).toString('hex');
  const accepted=await call(activate,{code,password});
  assert.equal(accepted.status,200);
  identity=await accepted.json();
}
assert.deepEqual(Object.keys(identity).sort(),['email','key','url']);
assert.equal((await call(activate,{code,password})).status,401);
const session=await credentials(identity.email,password);
assert.equal(session.status,200);
const token=(await session.json()).access_token;
const headers={apikey:config.key,Authorization:'Bearer '+token,'Content-Type':'application/json'};
const rpc=(name,body={})=>fetch(project+'/rest/v1/rpc/toolstack_'+name,{method:'POST',headers,body:JSON.stringify(body)});
assert.equal((await rpc('collection_taxonomy')).status,200);
assert.equal((await rpc('devices')).status,403);
assert.equal((await rpc('disable_collector',{p_id:old[0].id})).status,403);
assert.equal((await rpc('register_collector',{p_id:old[0].id,p_name:'禁止'})).status,403);
assert.equal((await rpc('library_state')).status,403);
assert.equal((await fetch(project+'/functions/v1/issue-device',{method:'POST',headers,body:'{}'})).status,403);
if (config.installerOnly) {
  // 本次只在独立测试库验证 Worker 调度，未启动桌面处理器。
  env.TOOLSTACK_STARS=JSON.stringify({email:identity.email,password,login:'fixture'});
  await worker.scheduled({},env);
  await worker.scheduled({},env);
  assert.deepEqual(await (await rpc('stars_fallback')).json(),{});
}
const device=(await (await call(devices,null,cookie)).json()).find(d=>d.name==='设备联调');
assert.equal((await call(devices,{operation:'disable',id:device.id},cookie)).status,200);
assert.equal((await rpc('collection_taxonomy')).status,403);
assert.equal((await rpc('stars_fallback')).status,403);
if (config.installerOnly) await assert.rejects(worker.scheduled({},env));
assert.equal((await rpc('submit_collection',{p_url:'https://example.test/',p_title:'拒绝'})).status,403);
assert.deepEqual(await (await call(devices,null,cookie)).json(),old);
assert.equal((await call('/api/admin/logout',{},cookie)).status,200);
assert.equal((await call(devices,null,cookie)).status,401);
console.log('PASS: 审核授权、单次兑换、设备登录、设备隔离、停用和旧会话拒绝。');
