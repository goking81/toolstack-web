'use strict';
const $ = s=>document.querySelector(s);
function display(online,message) {
  $('section').dataset.online=String(online);
  $('#status').textContent=message;
}
async function request(action,key) {
  $('#retry').disabled=$('#pair').disabled=true;
  try {
    const value=await chrome.runtime.sendMessage({action,key});
    if (value.error) { display(false,value.error); return; }
    display(value.connected,value.connected?'本机采集器已连接':value.paired?'已配对，采集器未连接':'等待连接本机采集器');
    $('#pending').textContent='待发送 '+value.pending+' 项';
    $('#hint').textContent=value.connected?'打开想收藏的网页，点击工具栏的吐司图标。':
      '请双击安装目录里的 start.cmd，保持窗口开启，再点击「重新连接并发送」。';
    $('#last').textContent=value.message && value.message!=='采集器已连接。'?'上次操作 · '+value.message:'';
    if (value.connected && action==='pair') $('details').open=false;
  } catch { display(false,'无法读取采集状态，请重新打开扩展设置。'); }
  finally { $('#retry').disabled=$('#pair').disabled=false; }
}
$('#pair').addEventListener('click',async()=>{
  try {
    const file=$('#config').files[0];
    if (!file || file.size>4096) throw new Error();
    const value=JSON.parse(await file.text());
    await request('pair',value.pairingKey);
  } catch { display(false,'请选择有效的 ToolStack 配对文件。'); }
});
$('#retry').addEventListener('click',()=>request('retry'));
async function showShortcut() {
  const commands=await chrome.commands.getAll();
  const key=commands.find(c=>c.name==='collect')?.shortcut;
  const keys=$('#keys');
  keys.replaceChildren();
  for (const text of (key || 'Alt+Shift+Z').split('+')) {
    if (keys.childElementCount) keys.append(' + ');
    const kbd=document.createElement('kbd');
    kbd.textContent=text;
    keys.append(kbd);
  }
  $('#binding').textContent=key?'收藏当前网页':'推荐组合 · 尚未绑定';
}
$('#shortcuts').addEventListener('click',async()=>{
  const browser=navigator.userAgent.includes('Edg/')?'edge':'chrome';
  const url=browser+'://extensions/shortcuts';
  try { await chrome.tabs.create({url}); }
  catch { $('#binding').textContent='在地址栏打开 '+url; }
});
chrome.tabs.onActivated.addListener(showShortcut);
window.addEventListener('focus',showShortcut);
showShortcut();
request('status');
