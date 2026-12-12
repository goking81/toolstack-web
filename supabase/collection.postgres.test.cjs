'use strict';
const assert = require('node:assert/strict');
const {execFile,spawn} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {createInterface} = require('node:readline');
const {promisify} = require('node:util');
const {setTimeout:delay} = require('node:timers/promises');
const {test} = require('node:test');
const exec = promisify(execFile);

test('PostgreSQL 两个设备的提交、互斥占用和过期接手',{timeout:45_000},async t=>{
  const a='00000000-0000-0000-0000-000000000001';
  const b='00000000-0000-0000-0000-000000000002';
  const other='00000000-0000-0000-0000-000000000003';
  const name='toolstack-pg-check-'+randomBytes(5).toString('hex');
  const docker = args=>exec('docker',args,{windowsHide:true});
  await docker(['run','--detach','--rm','--network','none','--name',name,'-e',
    'POSTGRES_HOST_AUTH_METHOD=trust','postgres:15-alpine']);
  t.after(()=>docker(['stop',name]).catch(()=>{}));

  const base=['exec',name,'psql','-X','-U','postgres','-Atq','-v','ON_ERROR_STOP=1'];
  const as = (user, statement) => `set local role authenticated; set local "request.jwt.claim.sub"='${user}'; ${statement}`;
  const sql = async (statement,app) => {
    const args=app?['exec','-e','PGAPPNAME='+app,...base.slice(1)]:base;
    const {stdout}=await docker([...args,'-c',statement]);
    return stdout.trim();
  };
  let ready=false;
  for (let i=0;i<35;i++) {
    try {
      // 容器初始化期间也会临时启动 PostgreSQL，必须拒绝仅监听 Unix socket 的过渡服务。
      const state=await sql("select current_setting('listen_addresses')::text");
      if (state) {ready=true;break;}
    } catch { /* 等待隔离容器初始化。 */ }
    await delay(150);
  }
  assert.equal(ready,true,'PostgreSQL started');
  const pgVersion=await sql("select current_setting('server_version')");
  t.diagnostic('PostgreSQL '+pgVersion+'；两条独立连接，模拟两台已注册设备。');

  const schema=readFileSync(join(__dirname,'migrations','20261130090631_toolstack_shared_collection.sql'),'utf8');
  await sql(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    grant usage on schema auth to authenticated, anon;
    ${schema}
    insert into auth.users values ('${a}'), ('${b}'), ('${other}');
    insert into toolstack_private.collector_devices(user_id,label)
        values ('${a}','电脑 A'),('${b}','电脑 B');
    insert into toolstack_private.blocklist values ('blocked.test');
  `);
  assert.equal(await sql("select has_schema_privilege('anon','toolstack_private','USAGE')"),'f');
  for (const routine of ['toolstack_submit_collection(text,text)','toolstack_claim_collection()','toolstack_finish_collection(bigint,uuid,boolean)']) {
    assert.equal(await sql("select has_function_privilege('anon','public."+routine+"','EXECUTE')"),'f');
  }
  await assert.rejects(sql('set local role anon; select public.toolstack_claim_collection()'),/permission denied/);
  await assert.rejects(sql(as(other,'select public.toolstack_claim_collection()')),/not active/);
  assert.equal(await sql(as(other,'select count(*) from toolstack_private.collection_jobs')),'0');

  async function hold(statement) {
    const child=spawn('docker',['exec','-i',...base.slice(1)],{windowsHide:true});
    let error='';
    child.stderr.setEncoding('utf8').on('data',chunk=>{error+=chunk;});
    const exited=new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('exit',code=>code===0?resolve():reject(new Error(error || 'psql exit '+code)));
    });
    exited.catch(()=>{});
    const lines=createInterface({input:child.stdout});
    const outputs=[];
    const locked=new Promise((resolve,reject)=>{
      lines.on('line',line=>line==='held'?resolve():outputs.push(line));
      exited.then(()=>reject(new Error('psql exited before acquiring lock')),reject);
    });
    child.stdin.write('begin;\n'+statement+';\n\\echo held\n');
    t.after(()=>{if (child.exitCode===null) child.stdin.end('rollback;\n');});
    await locked;
    return {value:JSON.parse(outputs.find(line=>line.startsWith('{'))),commit:()=>{
      child.stdin.end('commit;\n');
      return exited;
    }};
  }
  const submitA=await hold(as(a,"select public.toolstack_submit_collection('https://SAME.test:443/?x=1#one','首条')"));
  const submitB=sql(as(b,"select public.toolstack_submit_collection('https://same.test?x=1#two','重复')"),'toolstack-second-submitter');
  let waited=false;
  try {
    for (let i=0;i<20;i++) {
      const lock=await sql("select exists(select 1 from pg_stat_activity where application_name='toolstack-second-submitter' and wait_event_type='Lock')");
      if (lock==='t') {waited=true;break;}
      await delay(50);
    }
  } finally { await submitA.commit(); }
  const repeat=JSON.parse(await submitB);
  assert.equal(waited,true,'第二条提交实际在等待相同唯一索引记录');
  assert.equal(submitA.value.status,'queued');
  assert.equal(repeat.status,'duplicate');
  assert.equal(repeat.jobId,submitA.value.jobId);
  assert.equal(await sql('select count(*) from toolstack_private.collection_jobs'),'1');

  const claimA=await hold(as(a,'select public.toolstack_claim_collection()'));
  try { assert.equal(await sql(as(b,'select public.toolstack_claim_collection()')),''); }
  finally { await claimA.commit(); }
  const job=claimA.value;
  assert.equal(job.jobId,repeat.jobId);
  assert.equal(job.attempt,1);
  assert.equal(job.url,'https://same.test/?x=1');
  assert.equal(await sql(as(b,`select public.toolstack_finish_collection(${job.jobId},'${job.leaseToken}',true)`)),'f');
  await sql("update toolstack_private.collection_jobs set lease_until=now()-interval '1 second'");
  const claimB=JSON.parse(await sql(as(b,'select public.toolstack_claim_collection()')));
  assert.equal(claimB.jobId,job.jobId);
  assert.equal(claimB.attempt,2);
  assert.notEqual(claimB.leaseToken,job.leaseToken);
  assert.equal(await sql(as(a,`select public.toolstack_finish_collection(${job.jobId},'${job.leaseToken}',true)`)),'f');
  assert.equal(await sql(as(b,`select public.toolstack_finish_collection(${job.jobId},'${claimB.leaseToken}',true)`)),'t');
  assert.equal(await sql("select state from toolstack_private.collection_jobs where url like '%same.test%'"),'completed');

  const results=async(url,user=a)=>JSON.parse(await sql(as(user, "select public.toolstack_submit_collection('"+url+"','测试')")));
  assert.equal((await results('https://sub.blocked.test/')).status,'blocked');
  assert.equal((await results('https://user@invalid.test/')).status,'rejected');
  assert.equal((await results('https://newly-blocked.test/')).status,'queued');
  await sql("insert into toolstack_private.blocklist values ('newly-blocked.test')");
  assert.equal(await sql(as(b,'select public.toolstack_claim_collection()')),'');
  await sql("delete from toolstack_private.blocklist where domain='newly-blocked.test'");
  let last=JSON.parse(await sql(as(b,'select public.toolstack_claim_collection()')));
  for (const attempt of [2,3]) {
    await sql(`update toolstack_private.collection_jobs set lease_until=now()-interval '1 second' where id=${last.jobId}`);
    last=JSON.parse(await sql(as(b,'select public.toolstack_claim_collection()')));
    assert.equal(last.attempt,attempt);
  }
  await sql(`update toolstack_private.collection_jobs set lease_until=now()-interval '1 second' where id=${last.jobId}`);
  assert.equal(await sql(as(b,'select public.toolstack_claim_collection()')),'');
  assert.equal(await sql(`select state from toolstack_private.collection_jobs where id=${last.jobId}`),'failed');
  await sql(`update toolstack_private.collector_devices set active=false where user_id='${b}'`);
  await assert.rejects(sql(as(b,'select public.toolstack_claim_collection()')),/not active/);
});
