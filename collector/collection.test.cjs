'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {spawn} = require('node:child_process');
const {createHash,randomBytes} = require('node:crypto');
const {mkdtempSync,readFileSync,unlinkSync,rmdirSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {createInterface} = require('node:readline');
const {DatabaseSync} = require('node:sqlite');
const vm = require('node:vm');
const {createCatalogServer,seed} = require('../server.cjs');

function chromeHarness() {
  const event = () => ({
    addListener(handler) { this.handler=handler; },
    fire(...args) { return this.handler?.(...args); },
  });
  const state={};
  const nodes=new Map([['1',{id:'1',folderType:'bookmarks-bar',children:[]}]]);
  let nextId=2;
  const chrome = {
    action:{setBadgeText:async()=>{},setTitle:async()=>{},onClicked:event()},
    commands:{onCommand:event()},
    runtime:{onInstalled:event(),onStartup:event(),onMessage:event(),openOptionsPage:async()=>{state.opened=(state.opened ?? 0)+1;},
      getURL:path=>'chrome-extension://mock/'+path},
    storage:{local:{
      get:async key=>key===null?{...state}:{[key]:state[key]},
      set:async values=>Object.assign(state,values),
      remove:async key=>delete state[key],
    }},
    alarms:{get:async()=>null,create:async()=>{},onAlarm:event()},
    bookmarks:{
      onCreated:event(),onMoved:event(),
      getChildren:async id=>nodes.get(id).children,
      getTree:async()=>[{children:[nodes.get('1')]}],
      get:async id=>[nodes.get(id)],
      async create(item) {
        const row={...item,id:String(nextId++),children:[]};
        nodes.set(row.id,row);
        nodes.get(item.parentId).children.push(row);
        this.onCreated.fire(row.id,row);
        return row;
      },
    },
  };
  return {chrome,state,nodes};
}

test('旧内核书签栏兼容及新版同步栏优先级', async()=>{
  const {chrome,state,nodes}=chromeHarness();
  const bar=nodes.get('1');
  delete bar.folderType;
  const context=vm.createContext({chrome,URL,AbortSignal});
  vm.runInContext(readFileSync(join(__dirname,'extension','background.js'),'utf8'),context);
  const folder=()=>vm.runInContext('folder()',context);
  const first=await folder();
  assert.equal(first.parentId,'1');
  delete state.folderId;
  assert.equal((await folder()).id,first.id);
  assert.equal(bar.children.length,1);
  delete state.folderId;
  bar.unmodifiable='managed';
  await assert.rejects(folder(),/书签栏/);
  delete bar.unmodifiable;
  bar.folderType='bookmarks-bar';
  const cloud={id:'8',folderType:'bookmarks-bar',syncing:true,children:[]};
  nodes.set('8',cloud);
  chrome.bookmarks.getTree=async()=>[{children:[bar,cloud]}];
  assert.equal((await folder()).parentId,'8');
});

test('书签接口不可用时独立配对、诊断与断线直传',async()=>{
  const {chrome,state}=chromeHarness();
  chrome.bookmarks.getTree=async()=>{ throw new Error('书签不可用'); };
  let status=403;
  const fetch=async()=>Response.json({ok:true,status:'queued'},{status});
  const context=vm.createContext({chrome,fetch,URL,AbortSignal});
  vm.runInContext(readFileSync(join(__dirname,'extension','background.js'),'utf8'),context);
  const pair=()=>new Promise(resolve=>chrome.runtime.onMessage.fire({action:'pair',key:'b'.repeat(64)},
    {url:chrome.runtime.getURL('options.html')},resolve));
  assert.match((await pair()).error,/403/);
  status=401;
  assert.match((await pair()).error,/401/);
  assert.equal(state.pairingKey,undefined);
  status=200;
  const result=await pair();
  assert.ok(result.connected && result.direct);
  status=503;
  chrome.action.onClicked.fire({url:'https://demo.test/'});
  chrome.commands.onCommand.fire('collect',{url:'https://demo.test/#section'});
  await vm.runInContext('job',context);
  assert.equal(Object.keys(state).filter(k=>k.startsWith('pending:')).length,1);
  status=200;
  chrome.alarms.onAlarm.fire({name:'toolstack-retry'});
  await vm.runInContext('job',context);
  assert.equal(Object.keys(state).filter(k=>k.startsWith('pending:')).length,0);
});

test('Windows 收藏入口、本机权限、重发与网站可见性', {timeout:30_000}, async t => {
  const testDir=mkdtempSync(join(tmpdir(),'toolstack-capture-'));
  const dbPath=join(testDir,'catalog.sqlite');
  const db=new DatabaseSync(dbPath);
  seed(db);
  const password='synthetic-collector-test';
  const web=createCatalogServer(db,{adminPassword:password}).listen(0,'127.0.0.1');
  let python;
  t.after(async()=>{
    if (python?.exitCode===null) {
      const stopped=once(python,'exit');
      python.kill();
      await stopped;
    }
    const closed=once(web,'close');
    web.close();
    await closed;
    db.close();
    unlinkSync(dbPath);
    rmdirSync(testDir);
  });
  await once(web,'listening');
  const webOrigin='http://127.0.0.1:'+web.address().port;
  const pairingKey=randomBytes(32).toString('hex');
  python=spawn('python',['-B','-X','utf8','-u','-c',
    "import json, os, receiver; config=json.load(__import__('sys').stdin); server=receiver.make_server(config,0); print(server.server_port); server.serve_forever()"],{
    cwd:__dirname,stdio:['pipe','pipe','inherit'],windowsHide:true,
  });
  const lines=createInterface({input:python.stdout});
  python.stdin.end(JSON.stringify({pairingKey,database:dbPath}));
  const [listening]=await Promise.race([once(lines,'line'),once(python,'exit').then(()=>{throw new Error('采集器未启动');})]);
  const receiver='http://127.0.0.1:'+Number(listening);
  const manifest=JSON.parse(readFileSync(join(__dirname,'extension','manifest.json'),'utf8'));
  const origin='chrome-extension://'+createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest('hex')
    .slice(0,32).replace(/[a-f0-9]/g,c=>'abcdefghijklmnop'[parseInt(c,16)]);
  const edgeOrigin=origin.replace('chrome-extension://','extension://');
  const payload={url:'https://toolstack-collection.test/',title:'Windows 收藏验收'};
  const post=(body,from=origin,key=pairingKey)=>fetch(receiver+'/hook',{
    method:'POST',headers:{Origin:from,'Content-Type':'application/json',Authorization:'Bearer '+key},
    body:JSON.stringify(body),
  });
  assert.equal((await post(payload,'https://example.test')).status,403);
  assert.equal((await post(payload,origin,'invalid')).status,401);
  assert.equal((await post(payload,edgeOrigin,'invalid')).status,401);
  assert.equal((await post(payload,'extension://'+'a'.repeat(32))).status,403);
  const edgePreflight=await fetch(receiver+'/pair',{method:'OPTIONS',headers:{Origin:edgeOrigin}});
  assert.equal(edgePreflight.status,204);
  assert.equal(edgePreflight.headers.get('access-control-allow-origin'),edgeOrigin);
  const edgePair=await fetch(receiver+'/pair',{method:'POST',headers:{Origin:edgeOrigin,
    'Content-Type':'application/json',Authorization:'Bearer '+pairingKey},body:'{}'});
  assert.equal(edgePair.status,200);
  assert.equal(edgePair.headers.get('access-control-allow-origin'),edgeOrigin);
  assert.equal((await post({...payload,url:'file:///C:/important'})).status,200);
  assert.equal(db.prepare('SELECT count(*) AS n FROM collection_events').get().n,0);

  let online=true;
  const {chrome,state,nodes}=chromeHarness();
  let fileReads=0;
  const hostFetch=(url,options)=>{
    if (url===chrome.runtime.getURL('collector.json')) {
      fileReads++;
      return Response.json({pairingKey});
    }
    const endpoint=new URL(url);
    assert.equal(endpoint.origin,'http://127.0.0.1:7331');
    if (!online) throw new Error('采集器已停止');
    return fetch(receiver+endpoint.pathname,{...options,headers:{...options.headers,Origin:origin}});
  };
  const context=vm.createContext({chrome,fetch:hostFetch,URL,AbortSignal});
  vm.runInContext(readFileSync(join(__dirname,'extension','background.js'),'utf8'),context);
  async function settle(){
    for(let n=0;n<3;n++) await vm.runInContext('job',context);
  }
  function message(action,key){
    return new Promise(resolve=>chrome.runtime.onMessage.fire({action,key},{url:chrome.runtime.getURL('options.html')},resolve));
  }
  online=false;
  chrome.runtime.onInstalled.fire({reason:'install'});
  await settle();
  assert.equal(state.opened,1);
  assert.equal(state.pairingKey,undefined);
  online=true;
  chrome.runtime.onStartup.fire();
  await settle();
  assert.equal(state.pairingKey,pairingKey);
  chrome.runtime.onInstalled.fire({reason:'update'});
  await settle();
  assert.equal(state.opened,1);
  assert.equal((await message('status')).connected,true);
  assert.equal(fileReads,2);
  assert.ok((await message('pair','a'.repeat(64))).error);
  assert.equal(state.pairingKey,pairingKey);
  assert.equal((await message('pair',pairingKey)).paired,true);
  assert.equal(nodes.get(state.folderId).title,'ToolStack 土司');
  const collect=(url,title)=>chrome.commands.onCommand.fire('collect',{url,title});
  collect(payload.url+'#first',payload.title);
  await settle();
  assert.equal(state.status.message,'已收录到本机资源库');
  collect(payload.url+'#other',payload.title);
  await settle();
  assert.equal(state.status.message,'该链接已提交过，保留原记录');
  const copies=url=>nodes.get(state.folderId).children.filter(row=>row.url===url).length;
  assert.equal(copies(payload.url),1,'重复按键只应产生一个书签');
  await chrome.bookmarks.create({parentId:'1',url:'https://outside.test/',title:'普通书签'});
  await settle();
  assert.equal(db.prepare('SELECT count(*) AS n FROM collection_events').get().n,2);

  online=false;
  collect('https://queued.test/', '等待重发');
  chrome.action.onClicked.fire({url:'https://queued.test/#again',title:'重新点击'});
  collect('https://queued.test/', '等待重发');
  await settle();
  await message('retry');
  assert.equal(copies('https://queued.test/'),1);
  await settle();
  assert.equal((await message('status')).pending,1);
  assert.equal((await message('status')).connected,false);
  assert.equal(fileReads,2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM resources WHERE url='https://queued.test/'").get().n,0);
  online=true;
  chrome.alarms.onAlarm.fire({name:'toolstack-retry'});
  await settle();
  assert.equal((await message('status')).pending,0);
  await message('retry');
  assert.equal(copies('https://queued.test/'),1);
  collect('https://queued.test/?p=2','等待重发');
  await settle();
  assert.equal(copies('https://queued.test/?p=2'),1);
  collect('https://sub.example.com/', '被拦截的书签');
  await settle();
  assert.equal(state.status.message,'该域名已被 Blocklist 拦截');

  const concurrent=await Promise.all([post({url:'https://same.test/'}),post({url:'https://same.test/#same'})]);
  assert.deepEqual((await Promise.all(concurrent.map(r=>r.json()))).map(r=>r.status).sort(),['duplicate','stored']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM resources WHERE url=?').get(payload.url).n,1);
  const edgeCapture=await post({url:'https://toolstack-edge.test/',title:'Edge 收藏验收'},edgeOrigin);
  assert.equal(edgeCapture.status,200);
  assert.equal((await edgeCapture.json()).status,'stored');

  const publicIndex=await (await fetch(webOrigin+'/api/resources')).json();
  assert.ok(!publicIndex.resources.some(r=>r.name===payload.title));
  const login=await fetch(webOrigin+'/api/admin/session',{method:'POST',
    headers:{Origin:webOrigin,'Content-Type':'application/json'},body:JSON.stringify({password})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const admin=await (await fetch(webOrigin+'/api/admin/resources',{headers:{Cookie:cookie}})).json();
  assert.ok(admin.resources.some(r=>r.name===payload.title&&r.public===false));
  assert.ok(admin.collection.some(r=>r.title===payload.title&&r.status==='stored'));
  assert.ok(admin.collection.some(r=>r.status==='blocked'));
});
