'use strict';
// 收藏事件与本机 POST 的结构参考小耳 Save。原 MIT 声明见上一级 LICENSE.xiaoer。
const inbox = 'ToolStack 土司';
const receiver = 'http://127.0.0.1:7331';
const pendingPrefix = 'pending:';
const wakeup = 'toolstack-retry';
const keyFormat = /^[a-f0-9]{64}$/;
const statuses = {
  stored:['已收录到本机资源库','OK'],
  queued:['已加入共享采集队列','OK'],
  duplicate:['该链接已提交过，保留原记录','OK'],
  blocked:['该域名已被 Blocklist 拦截','!'],
  rejected:['链接不符合收录要求','!'],
  waiting:['未连接采集器，收藏已进入待传队列','…'],
};
let job = Promise.resolve();
function serial(work) {
  const next = job.then(work);
  job = next.catch(() => {});
  return next;
}
async function report(message, badge) {
  const status = {message,time:Date.now()};
  await chrome.storage.local.set({status});
  await chrome.action.setBadgeText({text:badge});
  await chrome.action.setTitle({title:'ToolStack 土司 · ' + message});
}
function urlFor(raw) {
  try {
    const u = new URL(raw);
    if (!['http:','https:'].includes(u.protocol) || u.username || u.password) return null;
    u.hash = '';
    return u.href.length <= 2048 ? u.href : null;
  } catch { return null; }
}
async function folder() {
  const {folderId} = await chrome.storage.local.get('folderId');
  if (folderId) {
    try {
      const [item] = await chrome.bookmarks.get(folderId);
      if (item && !item.url && item.title === inbox) return item;
    } catch { /* 收藏夹被移除后重新定位。 */ }
  }
  // 仅在书签栏直属节点寻找目标文件夹，不遍历既有收藏。
  const [root] = await chrome.bookmarks.getTree();
  const bars = root.children.filter(item=>item.folderType==='bookmarks-bar' && !item.unmodifiable);
  // Chromium 132/133 不提供 folderType。只认旧版标准书签栏，不猜测其他目录。
  const bar = bars.find(item=>item.syncing) ?? bars[0] ?? root.children.find(item=>
    item.id==='1' && !item.folderType && !item.unmodifiable && !item.url);
  if (!bar) throw new Error('找不到可用的书签栏。');
  const existing = bar.children?.find(item=>item.title===inbox && !item.url && !item.unmodifiable);
  const result = existing ?? await chrome.bookmarks.create({parentId:bar.id,title:inbox});
  await chrome.storage.local.set({folderId:result.id});
  return result;
}
class PairError extends Error {}
async function send(path, token, body) {
  const response = await fetch(receiver + path,{
    method:'POST', redirect:'error', credentials:'omit',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
    body:JSON.stringify(body), signal:AbortSignal.timeout(15000),
  });
  if (response.status===401) throw new PairError('401 · 配对文件不匹配，请选择这台电脑安装目录中的 collector.json。');
  if (response.status===403) throw new PairError('403 · 采集器拒绝了扩展来源，请核对扩展 ID。');
  if (!response.ok) throw new PairError('本机采集器返回 HTTP '+response.status+'。');
  return response.json();
}
async function pair(key) {
  if (!keyFormat.test(key ?? '')) throw new PairError('文件中没有有效配对码，请选择本机 collector.json。');
  if ((await send('/pair',key,{})).ok !== true) throw new PairError('7331 端口未返回有效的配对结果。');
  await chrome.storage.local.set({pairingKey:key});
  // 浏览器的书签接口异常不应阻断已经验证的连接。
  try { await folder(); } catch { await chrome.storage.local.remove('folderId'); }
  await report('采集器已连接。','');
}
async function autoPair() {
  if ((await chrome.storage.local.get('pairingKey')).pairingKey) return true;
  // 只读取本机安装目录内的配对文件，已手动连接的设备保持原样。
  try {
    const res = await fetch(chrome.runtime.getURL('collector.json'),{cache:'no-store'});
    if (!res.ok) return false;
    await pair((await res.json()).pairingKey);
    return true;
  } catch { return false; }
}
async function drain() {
  if (!await autoPair()) return;
  const stored = await chrome.storage.local.get(null);
  for (const [key, payload] of Object.entries(stored).filter(([key])=>key.startsWith(pendingPrefix)).slice(0,10)) {
    try {
      const result = await send('/hook',stored.pairingKey,payload);
      if (!Object.hasOwn(statuses,result.status) || result.status==='waiting') throw new Error('状态未知。');
      await chrome.storage.local.remove(key);
      await report(...statuses[result.status]);
    } catch {
      await report(...statuses.waiting);
      break;
    }
  }
}
async function queue(id, item) {
  const {folderId} = await chrome.storage.local.get('folderId');
  const url = urlFor(item.url);
  if (!url || !folderId || item.parentId !== folderId) return;
  const key=pendingPrefix+id;
  await chrome.storage.local.set({[key]:{url,title:String(item.title ?? '').slice(0,100)}});
  await drain();
}
async function collect(tab) {
  if (!await autoPair()) {
    await chrome.runtime.openOptionsPage();
    return;
  }
  const url = urlFor(tab?.url);
  if (!url) return report('此页面不能加入土司收藏夹。','!');
  const title=String(tab.title || url).slice(0,100);
  try {
    const target = await folder();
    const existing = (await chrome.bookmarks.getChildren(target.id)).find(item=>item.url && urlFor(item.url)===url);
    if (existing) return queue(existing.id,existing);
    await chrome.bookmarks.create({parentId:target.id,title,url});
  } catch {
    // 无法识别书签栏时，只发送用户主动点击或按快捷键选择的页面。
    await chrome.storage.local.remove('folderId');
    await chrome.storage.local.set({[pendingPrefix+'direct:'+url]:{url,title}});
    await drain();
  }
}
async function schedule() {
  if (!await chrome.alarms.get(wakeup)) await chrome.alarms.create(wakeup,{periodInMinutes:1});
}
function run(work) {
  serial(work).catch(()=>report('收藏操作未完成，请打开扩展设置检查。','!').catch(()=>{}));
}
chrome.bookmarks.onCreated.addListener((id,item)=>run(()=>queue(id,item)));
chrome.bookmarks.onMoved.addListener((id, moved)=>run(async()=>{
  const {folderId} = await chrome.storage.local.get('folderId');
  if (!folderId || moved.parentId!==folderId || moved.oldParentId===folderId) return;
  const [item]=await chrome.bookmarks.get(id);
  if (item) await queue(id,item);
}));
chrome.commands.onCommand.addListener((name,tab)=>{ if(name==='collect') run(()=>collect(tab)); });
chrome.action.onClicked.addListener(tab=>run(()=>collect(tab)));
chrome.alarms.onAlarm.addListener(alarm=>{ if(alarm.name===wakeup) run(drain); });
function pairMessage(e) {
  return e instanceof PairError ? e.message : '连接未完成，请在本浏览器打开 http://127.0.0.1:7331/health 检查采集器及扩展访问权限。';
}
function connect(info) {
  run(async()=>{
    await schedule();
    await drain();
    if (info?.reason==='install') await chrome.runtime.openOptionsPage();
  });
}
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if (sender.url !== chrome.runtime.getURL('options.html')) return;
  if (!['pair','retry','status'].includes(message?.action)) return;
  serial(async()=>{
    if (message.action==='pair') await pair(message.key);
    await schedule();
    if (message.action!=='status') await drain();
    else await autoPair();
    const stored=await chrome.storage.local.get(null);
    let connected=message.action==='pair', error='';
    if (!connected && stored.pairingKey) {
      try { connected=(await send('/pair',stored.pairingKey,{})).ok===true; }
      catch (e) { error=pairMessage(e); }
    }
    return {connected,error,direct:!stored.folderId,message:stored.status?.message,pending:Object.keys(stored).filter(key=>key.startsWith(pendingPrefix)).length,
      paired:!!stored.pairingKey};
  }).then(reply,e=>reply({error:pairMessage(e)}));
  return true;
});
