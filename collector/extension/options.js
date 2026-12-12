'use strict';
const $ = s=>document.querySelector(s);
async function request(action, key) {
  try {
    const value=await chrome.runtime.sendMessage({action,key});
    $('#status').textContent=value.error ?? ((value.message ?? (value.paired?'已配对':'尚未配对'))+' · 待发送 '+value.pending+' 项');
  } catch { $('#status').textContent='无法读取采集状态，请重新打开设置。'; }
}
$('#pair').addEventListener('click',async()=>{
  try {
    const file=$('#config').files[0];
    if (!file || file.size>4096) throw new Error();
    const value=JSON.parse(await file.text());
    await request('pair',value.pairingKey);
  } catch { $('#status').textContent='请选择有效的 ToolStack 配对文件。'; }
});
$('#retry').addEventListener('click',()=>request('retry'));
request('status');
