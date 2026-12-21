'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const routes = {resources:'资源管理', collection:'采集记录', trash:'回收站', taxonomy:'分类与标签', settings:'系统设置',devices:'采集设备'};
const kinds = {purpose:'用途', form:'形态', tag:'标签'};
let state, route, query='', sort='latest', purpose='', form='', visibility='all', page=0, busy=false, toastTimer;
let entries = [];
let sharedState, sharedError='', sharedBefore=null, sharedRequest=0;
const selected = new Set();

async function request(path, payload) {
  const options = payload === undefined ? {} : {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
  };
  const response = await fetch('/api/admin/' + path, options);
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error ?? '操作失败，请重试。'), {status:response.status});
  return value;
}

function notice(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 4000);
}

function loginView(configured) {
  state=null; entries=[]; selected.clear();
  sharedState=null; sharedRequest++;
  $('#sidebar').hidden=true;
  $('#main').innerHTML = `<section class="panel admin-login">
    <h1>管理员登录</h1>
    ${configured
      ? '<form id="login"><label class="field">管理员口令<input name="password" type="password" autocomplete="current-password" maxlength="128" required></label><p class="error" role="alert"></p><button class="primary">登录</button></form>'
      : '<p>本机尚未设置管理员口令。</p><p>用项目里的 <code>start-admin.cmd</code> 启动带管理权限的本机预览。</p><a class="inline-link" href="/">返回资源库</a>'}
  </section>`;
}

function refreshState(next) {
  state = next;
  entries = TS.index(state.resources);
}
async function start() {
  try {
    const session = await request('session');
    if (!session.authenticated) return loginView(session.configured);
    refreshState(await request('resources'));
    navigate();
  } catch {
    $('#main').innerHTML = '<section class="panel"><h1>暂时无法读取管理状态</h1><button data-action="retry">重试</button></section>';
  }
}
function navigate() {
  if ($('#device-code')) $('#confirm').close();
  const name = location.hash.slice(1);
  route = Object.hasOwn(routes, name) && (name !== 'devices' || state?.deviceSetup) ? name : 'resources';
  query=purpose=form=''; sort='latest'; visibility='all'; page=0; selected.clear();
  sharedBefore=null;
  sharedState=null;
  sharedError='';
  sharedRequest++;
  if (state) render();
  if (state?.shared && route === 'collection') void loadShared();
}

function render() {
  $('#sidebar').hidden=false;
  $('#sidebar').innerHTML = `<div class="aside-label">管理工作区</div>
    ${Object.entries(routes).filter(([key])=>key!=='devices'||state.deviceSetup).map(([key,label],i) => `<a class="side-item ${route===key?'active':''}" href="#${key}" ${route===key?'aria-current="page"':''}><span class="ico" aria-hidden="true">${['▦','↓','↻','▤','⚙','▣'][i]}</span>${label}</a>`).join('')}
    <div class="side-divider"></div><button class="side-item" data-action="logout">退出登录</button>`;
  document.title = routes[route] + ' · ToolStack 土司';
  if (route === 'resources' || route === 'trash') renderResources();
  else if (route === 'collection') renderCollection();
  else if (route === 'taxonomy') renderTaxonomy();
  else if (route === 'devices') renderDevices();
  else renderSettings();
}
function options(kind, current='', empty='') {
  const names = state.taxonomy.filter(item => item.kind === kind).map(item => item.name);
  return (empty ? `<option value="">${esc(empty)}</option>` : '') +
    names.map(name => `<option ${name===current?'selected':''} value="${esc(name)}">${esc(name)}</option>`).join('');
}
function renderResources() {
  const trash = route === 'trash';
  const active = state.resources.filter(r => !r.deleted);
  const numbers = [['资源总数',active.length],['公开资源',active.filter(r=>r.public).length],
    ['私有资源',active.filter(r=>!r.public).length],['回收站',state.resources.length-active.length]];
  $('#main').innerHTML = `<div class="page-head"><div><div class="eyebrow">WORKSPACE / ${trash?'TRASH':'RESOURCES'}</div>
    <h1>${routes[route]}</h1><p>${trash?'恢复后，资源将沿用原来的公开权限。':'为每一件好工具，找到合适的位置。'}</p></div>
    ${trash?'':'<button class="primary" data-action="new">＋ 添加资源</button>'}</div>
    ${trash?'':`<div class="stats">${numbers.map(([label,n])=>`<div class="stat"><span>${label}</span><strong>${n.toLocaleString()}</strong></div>`).join('')}</div>`}
    <div class="toolbar"><div class="search"><span class="search-icon" aria-hidden="true">⌕</span>
      <input id="admin-search" type="search" aria-label="搜索管理资源" placeholder="搜索名称、简介、分类或标签…" value="${esc(query)}"></div>
      ${trash?'':`<select id="visibility" aria-label="公开权限筛选">
        <option value="all">全部权限</option><option value="public" ${visibility==='public'?'selected':''}>公开</option><option value="private" ${visibility==='private'?'selected':''}>私有</option></select>`}
      <select id="purpose" aria-label="用途筛选">${options('purpose',purpose,'全部用途')}</select>
      <select id="form" aria-label="形态筛选">${options('form',form,'全部形态')}</select>
      <select id="sort" aria-label="排序方式">${[['latest','最近收录'],['name','名称 A–Z'],['stars','GitHub Stars']].map(([key,label])=>`<option value="${key}" ${sort===key?'selected':''}>${label}</option>`).join('')}</select>
    </div><div id="resource-table"></div>`;
  $('#purpose').value=purpose;
  $('#form').value=form;
  renderRows();
}
function renderRows() {
  const trash = route === 'trash';
  const active = entries.filter(({r}) => r.deleted === trash && (trash || visibility==='all' || r.public===(visibility==='public')));
  const results = TS.search(active,{query,purpose,form,sort});
  const pageCount = Math.max(1,Math.ceil(results.length/24));
  page=Math.min(page,pageCount-1);
  const rows=results.slice(page*24,page*24+24);
  const currentFocus = document.activeElement?.getAttribute('data-select');
  const pageFocus = document.activeElement?.id==='select-page';
  const button = (value,label,cls='') => `<button class="${cls}" data-bulk="${value}" ${selected.size?'':'disabled'}>${label}</button>`;
  $('#resource-table').innerHTML = `<div class="panel table-wrap">
    <div class="batch"><span aria-live="polite">已选 ${selected.size} 项</span>
      ${trash?button('restore','恢复所选'):button('public','设为公开')+button('private','设为私有')+button('category','更改分类')+button('trash','移至回收站','danger')}
      <button data-action="deselect" ${selected.size?'':'disabled'}>取消选择</button><small>全选仅当前页，操作覆盖已选项</small></div>
    <table><thead><tr><th><input id="select-page" type="checkbox" aria-label="选择当前页"
      ${rows.length&&rows.every(r=>selected.has(r.id))?'checked':''} ${rows.length?'':'disabled'}></th>
      <th>资源</th><th>用途 / 形态</th><th>公开权限</th><th>收录日期</th><th>操作</th></tr></thead><tbody>
    ${rows.map(r=>`<tr><td><input type="checkbox" data-select="${r.id}" aria-label="选择 ${esc(r.name)}" ${selected.has(r.id)?'checked':''}></td>
      <td class="name-cell"><strong>${esc(r.name)}</strong><small>${esc(r.url)}</small></td>
      <td>${esc(r.purpose)}<br>${esc(r.form)}</td>
      <td>${trash?`<span class="status ${r.public?'':'private'}">${r.public?'公开':'私有'}</span>`:`<button data-toggle="${r.id}" class="status ${r.public?'':'private'}" aria-label="${esc(r.name)} 当前${r.public?'公开':'私有'}，切换权限">● ${r.public?'公开':'私有'}</button>`}</td>
      <td>${new Date(r.created).toLocaleDateString('zh-CN')}</td>
      <td>${trash?`<button data-restore="${r.id}">恢复</button>`:`<button data-edit="${r.id}" aria-label="编辑 ${esc(r.name)}">编辑</button>`}</td></tr>`).join('') || '<tr><td colspan="6">没有符合条件的资源。</td></tr>'}
    </tbody></table></div>
    <div class="pager"><span>共 ${results.length.toLocaleString()} 项 · 第 ${page+1} / ${pageCount} 页</span>
    <div class="actions"><button data-action="prev" ${page===0?'disabled':''}>上一页</button><button data-action="next" ${page+1>=pageCount?'disabled':''}>下一页</button></div></div>`;
  if (pageFocus) $('#select-page')?.focus();
  else if (currentFocus) $(`[data-select="${Number(currentFocus)}"]`)?.focus();
}
function showDialog(id, html) {
  const dialog = $(id);
  dialog.innerHTML=html;
  dialog.showModal();
}
function editResource(existing, shared=false) {
  const r = existing ?? {id:null, name:'', url:'', description:'', tags:[], public:state.defaultPublic};
  showDialog('#drawer', `<form id="edit-resource" data-id="${r.id??''}"
    ${Number.isSafeInteger(r.revision)?`data-revision="${r.revision}"`:''} ${shared?'data-shared-review':''}>
    <div class="drawer-head"><h2 id="drawer-title">${existing?'编辑资源':'添加资源'}</h2><button type="button" data-action="close" aria-label="关闭编辑抽屉">×</button></div>
    ${r.screenshot?`<div class="drawer-preview"><div class="thumb"><img src="${esc(r.screenshot)}" alt="资源截图"></div></div>`:''}
    ${state.shared && r.public && Number.isSafeInteger(r.revision) ? '<div><button type="button" data-action="refresh-preview">重新截图</button> <small role="status">只更新已保存网址的图片，保留简介和分类。</small></div>':''}
    <label class="field">资源名称<input name="name" value="${esc(r.name)}" required maxlength="100" autofocus></label>
    <label class="field">资源链接<input name="url" type="url" value="${esc(r.url)}" required maxlength="2048" ${shared?'readonly':''}>${shared?'':'<small>变更链接会清除原截图。</small>'}</label>
    <label class="field">一句话中文简介<textarea name="description" required maxlength="160">${esc(r.description)}</textarea></label>
    <div class="two-col"><label class="field">用途<select name="purpose" required>${options('purpose',r.purpose,'请选择')}</select></label>
    <label class="field">形态<select name="form" required>${options('form',r.form,'请选择')}</select></label></div>
    <label class="field">标签<input name="tags" value="${esc(r.tags.join('，'))}" maxlength="180"><small>以逗号分隔</small></label>
    <label class="switch-row">公开资源<input type="checkbox" name="public" ${r.public?'checked':''}></label>
    ${r.screenshot&&!shared?'<label class="switch-row">移除截图<input type="checkbox" name="clearScreenshot"></label>':''}
    <p class="error" role="alert"></p><div class="drawer-footer"><button type="button" data-action="close">取消</button><button class="primary">保存资源</button></div>
  </form>`);
}
function reviewBulk(operation, ids) {
  const labels={public:'设为公开',private:'设为私有',trash:'移至回收站',restore:'恢复',category:'更改分类'};
  showDialog('#confirm', `<form id="bulk-action" data-operation="${operation}" data-ids="${ids.join(',')}">
    <h2 id="confirm-title">${labels[operation]}</h2><p>将操作 ${ids.length} 项资源。${operation==='trash'?'资源可从回收站恢复。':''}</p>
    ${operation==='category'?`<label class="field">用途<select name="purpose">${options('purpose','','保持原用途')}</select></label>
      <label class="field">形态<select name="form">${options('form','','保持原形态')}</select></label>`:''}
    <p class="error" role="alert"></p><div class="drawer-footer"><button type="button" data-action="close">取消</button><button class="primary">确认</button></div></form>`);
}
async function loadShared(before=null) {
  const version = ++sharedRequest;
  try {
    const next = await request('shared' + (before === null ? '' : '?before=' + before));
    if (version !== sharedRequest) return;
    sharedState=next; sharedError=''; sharedBefore=before;
  } catch (error) {
    if (version !== sharedRequest) return;
    if (error.status === 401) return loginView(true);
    sharedError=error.message;
  }
  if (route === 'collection') renderCollection();
}
function sharedStatus(job) {
  if (job.deleted) return '回收站';
  if (job.state==='completed') return job.hasDraft ? (job.public?'已公开':'私有') : '已完成';
  if (job.state==='failed') return '失败';
  if (job.state==='leased') return '采集中';
  if (job.blocked) return 'Blocklist 已拦截';
  return job.retries?'重试排队中':'待采集';
}
function renderShared() {
  const jobs = sharedState?.jobs.slice(0,50) ?? [];
  const newer = sharedBefore !== null, older = sharedState?.jobs.length > 50;
  const stars = sharedState?.stars;
  const starStatus = {running:'同步中', completed:'已同步', failed:'上次同步失败'};
  const errors = {capture_failed:'网页截图失败', model_failed:'模型未返回有效草稿',
    analysis_not_authorized:'已尝试生成或本次占用超时', processor_failed:'处理器执行失败'};
  return `<section><div class="page-head"><h2>共享队列</h2><button data-action="refresh-shared">刷新</button></div>
    ${sharedError?`<p class="error" role="alert">${esc(sharedError)}</p>`:''}
    ${stars?.account?`<p class="muted">GitHub Stars · ${esc(stars.account)} · ${esc(starStatus[stars.status] ?? '等待同步')}
      ${stars.lastSync?` · 最近成功 ${new Date(stars.lastSync).toLocaleString('zh-CN')} · 检查 ${stars.scanned} 条，新增 ${stars.queued} 条`:''}</p>`:''}
    <div class="panel table-wrap"><table><thead><tr><th>资源</th><th>状态</th><th>时间</th><th>操作</th></tr></thead><tbody>
    ${jobs.map(job=>`<tr><td class="name-cell"><strong>${esc(job.name ?? job.title)}</strong><small>${esc(job.url)}</small></td>
    <td>${esc(sharedStatus(job))}${job.state==='failed'?`<br><small>${esc(errors[job.failureCode] ?? '采集占用多次超时')}</small>`:''}
    ${job.retries?`<br><small>已重试 ${job.retries} 次</small>`:''}</td><td>${new Date(job.createdAt).toLocaleString('zh-CN')}</td>
    <td>${job.hasDraft&&!job.deleted?`<button data-review="${job.id}">编辑</button>`:job.state==='failed'?
      `<button data-retry-job="${job.id}" ${job.blocked?'disabled title="请先检查共享 Blocklist"':''}>重试</button>`:''}</td></tr>`).join('') ||
      `<tr><td colspan="4">${sharedState?'暂无任务。':'正在读取共享队列…'}</td></tr>`}</tbody></table></div>
    ${newer||older?`<div class="pager"><button data-action="latest-shared" ${newer?'':'disabled'}>最新任务</button>
    <button data-before="${jobs.at(-1)?.id ?? ''}" ${older?'':'disabled'}>更早任务</button></div>`:''}
    ${sharedState?.notices.length?`<details class="panel"><summary>最近重复与拦截</summary>
    ${sharedState.notices.map(item=>`<p><strong>${item.status==='duplicate'?'重复收藏':'Blocklist 拦截'}</strong> · ${esc(item.title)}<br>
    <small>${esc(item.url)} · ${new Date(item.createdAt).toLocaleString('zh-CN')}</small></p>`).join('')}</details>`:''}</section>`;
}
function renderCollection() {
  const labels = {stored:'已收录为私有', duplicate:'重复，保留原记录', blocked:'Blocklist 已拦截'};
  $('#main').innerHTML = `<h1>采集记录</h1>${state.shared?renderShared():`<p class="muted">本机 Windows 采集器 · 最近 50 条</p>
    <div class="panel table-wrap"><table><thead><tr><th>资源</th><th>状态</th><th>时间</th></tr></thead><tbody>
    ${state.collection.map(item => `<tr><td class="name-cell"><strong>${esc(item.title)}</strong><small>${esc(item.url)}</small></td>
    <td>${esc(labels[item.status] ?? item.status)}</td><td>${new Date(item.created).toLocaleString('zh-CN')}</td></tr>`).join('') || '<tr><td colspan="3">暂无采集记录。</td></tr>'}
    </tbody></table></div>`}`;
}
function renderTaxonomy() {
  $('#main').innerHTML = `<h1>分类与标签</h1><div class="two-col">
    ${Object.entries(kinds).map(([kind,label])=>`<section class="panel"><h2>${label}</h2>
      ${state.taxonomy.filter(item=>item.kind===kind).map(({id,name})=>`<div class="taxonomy-row"><span>${esc(name)}</span>
        <button data-rename="${id}" aria-label="重命名 ${esc(name)}">重命名</button><button class="danger" data-tax-delete="${id}" aria-label="删除 ${esc(name)}">删除</button></div>`).join('')}
      <form class="form-row" data-kind="${kind}"><label class="field">新增${label}<input name="name" maxlength="24" required></label><button>添加</button></form>
    </section>`).join('')}</div>`;
}
function editTaxon(id, operation) {
  const item = state.taxonomy.find(x=>x.id===id);
  const rename = operation==='rename';
  showDialog('#confirm', `<form id="edit-taxon" data-id="${id}" data-operation="${operation}">
    <h2 id="confirm-title">${rename?'重命名':'删除'}${kinds[item.kind]}</h2>
    ${rename?`<label class="field">名称<input name="name" value="${esc(item.name)}" maxlength="24" required autofocus></label>`:`<p>删除「${esc(item.name)}」？</p>`}
    <p class="error" role="alert"></p><div class="drawer-footer"><button type="button" data-action="close">取消</button><button class="primary">确认</button></div></form>`);
}
function renderDevices() {
  $('#main').innerHTML = `<div class="eyebrow">WORKSPACE / DEVICES</div><h1>采集设备</h1>
    <p class="muted">每台电脑单独授权。更换电脑时，可在这里停用旧设备。</p>
    <div class="two-col">
      <section class="panel"><h2>连接新电脑</h2>
        <p>在新电脑上解压安装包，双击 Install.cmd。等向导提示输入授权码时，在这里生成。</p>
        <form id="issue-device">
          <label class="field">设备名称<input name="name" maxlength="40" required autocomplete="off" placeholder="例如 家里的笔记本"></label>
          <p class="error" role="alert"></p>
          <div class="device-actions"><button class="primary">生成一次性授权码</button>
            <a class="inline-link" href="https://github.com/goking81/toolstack-web/releases/latest/download/ToolStack-Windows.zip" rel="noreferrer">下载 Windows 安装包 ↓</a></div>
        </form>
      </section>
      <section class="panel"><h2>已授权设备</h2>
        <div id="devices" aria-live="polite">正在读取设备…</div>
        <p class="muted">停用后，该设备不能再提交或领取任务。已收藏的资源会保留。</p>
      </section>
    </div>`;
  void loadDevices();
}
async function loadDevices() {
  const slot = $('#devices');
  if (!slot) return;
  try {
    const devices = await request('devices');
    slot.innerHTML = devices.map(d => `<div class="taxonomy-row"><span>${esc(d.name)}</span>
      <button class="danger" data-disable="${esc(d.id)}" aria-label="停用 ${esc(d.name)}">停用</button></div>`).join('') || '<p>还没有授权设备。</p>';
  } catch (error) {
    if (!slot.isConnected) return;
    if (error.status === 401) return loginView(true);
    slot.innerHTML = '<p role="alert">读取设备失败。</p><button data-action="reload-devices">重试</button>';
  }
}
async function manageDevice(form, fields) {
  busy=true;
  const issue = form.id==='issue-device';
  form.querySelector('.error').textContent='';
  const button = form.querySelector('button.primary');
  button.disabled=true;
  try {
    const result=await request('devices',issue ? {operation:'issue',name:fields.get('name')} :
      {operation:'disable',id:form.dataset.id});
    if (!form.isConnected || route!=='devices') return;
    if (issue) {
      form.reset();
      showDialog('#confirm', `<h2 id="confirm-title">连接新电脑</h2>
        <p>把授权码粘贴到安装向导。仅用一次，关闭后不再显示。若已过期，请停用这条登记再重新生成。</p>
        <label class="field">一次性授权码<input id="device-code" value="${esc(result.code)}" readonly autocomplete="off"></label>
        <div class="drawer-footer"><button data-action="close">关闭</button><button class="primary" data-action="copy-code">复制授权码</button></div>`);
      const field=$('#device-code');
      $('#confirm').addEventListener('close',()=>field.remove(),{once:true});
    } else {
      form.closest('dialog')?.close();
      notice('设备已停用。');
    }
    void loadDevices();
  } catch (error) {
    if (error.status===401) {
      form.closest('dialog')?.close();
      return loginView(true);
    }
    form.querySelector('.error').textContent=error.message;
    void loadDevices();
  } finally { busy=false; button.disabled=false; }
}
function renderSettings() {
  const prefix=state.shared?'共享':'';
  $('#main').innerHTML = `<h1>系统设置</h1><div class="two-col">
    <section class="panel"><h2>资源公开权限</h2><form id="settings">
      ${state.shared?'<p class="muted">AI 采集完成后自动公开。含已识别凭据参数或被屏蔽的链接保持私有。可在资源管理中随时修改或转为私有。</p>':''}
      <label class="switch-row">${state.shared?'手动添加的资源默认公开':'新资源默认公开'}<input type="checkbox" name="defaultPublic" ${state.defaultPublic?'checked':''}></label>
      <button class="primary">保存设置</button></form></section>
    <section class="panel"><h2>${prefix} Blocklist</h2><p class="muted">${state.shared?'连接同一项目的采集器':'本机采集器'}会拦截名单中的域名及其子域名。</p>
      ${state.blocklist.map(host=>`<div class="taxonomy-row"><span>${esc(host)}</span><button data-remove-domain="${esc(host)}" aria-label="移除${prefix?prefix+'域名':''} ${esc(host)}">移除</button></div>`).join('') || '<p>名单为空。</p>'}
      <form id="blocklist" class="form-row"><label class="field">添加${prefix}域名<input name="domain" placeholder="example.com" required maxlength="253"></label><button>添加</button></form>
    </section></div>`;
}
function actionFrom(form, fields) {
  if (form.id === 'edit-resource') return {...Object.fromEntries(fields),
    action:form.hasAttribute('data-shared-review')?'sharedReview':'resource',
    ...(form.dataset.revision === undefined ? {} : {revision:Number(form.dataset.revision)}),
    id:form.dataset.id ? Number(form.dataset.id) : null, public:fields.has('public'), clearScreenshot:fields.has('clearScreenshot')};
  if (form.id === 'retry-job') return {action:'sharedRetry', id:Number(form.dataset.id), retries:Number(form.dataset.retries)};
  if (form.id === 'bulk-action') return {action:'bulk', operation:form.dataset.operation, ids:form.dataset.ids.split(',').map(Number), ...Object.fromEntries(fields)};
  if (form.dataset.kind) return {action:'taxonomy', operation:'add', kind:form.dataset.kind, name:fields.get('name')};
  if (form.id === 'edit-taxon') return {action:'taxonomy', operation:form.dataset.operation, id:Number(form.dataset.id), name:fields.get('name')};
  if (form.id === 'settings') return {action:'settings', defaultPublic:fields.has('defaultPublic')};
  if (form.id === 'blocklist') return {action:'blocklist', operation:'add', domain:fields.get('domain')};
  return null;
}
async function save(input, form) {
  if (busy) return;
  busy=true;
  const submit = form?.querySelector('button:not([type="button"])');
  if (submit) submit.disabled=true;
  let saved=false;
  try {
    await request('actions',input);
    saved=true;
    if (route === 'resources' || route === 'trash') {
      if (input.action==='bulk' && ['trash','restore'].includes(input.operation)) input.ids.forEach(id=>selected.delete(id));
    }
    form?.closest('dialog')?.close();
    refreshState(await request('resources'));
    // 分类改名后不保留已不存在的选择。
    if (!state.taxonomy.some(x=>x.kind==='purpose' && x.name===purpose)) purpose='';
    if (!state.taxonomy.some(x=>x.kind==='form' && x.name===form)) form='';
    render();
    if (input.action.startsWith('shared')) await loadShared(sharedBefore);
    if (input.action === 'resource') (input.id ? $(`[data-edit="${input.id}"]`) : $('[data-action="new"]'))?.focus();
    if (input.action === 'sharedReview') $(`[data-review="${input.id}"]`)?.focus();
    if (input.action === 'sharedRetry') $('[data-action="refresh-shared"]')?.focus();
    notice(input.action === 'sharedRetry'?'已加入重试队列。':'已保存。');
  } catch (error) {
    if (error.status===401) {
      document.querySelectorAll('dialog[open]').forEach(dialog=>dialog.close());
      loginView(true);
      notice('登录已失效，请重新登录。');
    } else if (saved) {
      notice('已保存，但列表刷新失败。请重新载入页面查看。');
    } else {
      const inline=form?.querySelector('.error');
      if (inline) inline.textContent=error.message;
      else notice(error.message);
    }
  } finally {
    busy=false;
    if (submit) submit.disabled=false;
  }
}

document.addEventListener('submit', async event => {
  event.preventDefault();
  const form=event.target;
  if (busy) return;
  const fields=new FormData(form);
  if (form.id==='issue-device' || form.id==='disable-device') return manageDevice(form,fields);
  if (form.id==='login') {
    busy=true;
    const button=form.querySelector('button');
    button.disabled=true;
    try { await request('session',{password:fields.get('password')}); await start(); }
    catch (error) { form.querySelector('.error').textContent=error.message; }
    finally { form.reset(); button.disabled=false; busy=false; }
    return;
  }
  const input=actionFrom(form,fields);
  if (input) await save(input,form);
});
function searchInput(event) {
  if (event.target.id==='admin-search' && !event.isComposing) { query=event.target.value;page=0;renderRows(); }
}
document.addEventListener('input', searchInput);
document.addEventListener('compositionend', searchInput);
document.addEventListener('change', event => {
  const t=event.target;
  if (t.dataset.select || t.id==='select-page') {
    const ids=t.dataset.select?[Number(t.dataset.select)]:[...document.querySelectorAll('[data-select]')].map(x=>Number(x.dataset.select));
    ids.forEach(id=>t.checked?selected.add(id):selected.delete(id));
  } else {
    if (t.id==='visibility') visibility=t.value;
    else if (t.id==='purpose') purpose=t.value;
    else if (t.id==='form') form=t.value;
    else if (t.id==='sort') sort=t.value;
    else return;
    page=0;
  }
  renderRows();
});
document.addEventListener('click', async event => {
  if (event.target.closest('.skip')) { event.preventDefault();$('#main').focus();return; }
  const b=event.target.closest('button');
  if (!b || busy) return;
  const d=b.dataset;
  if (d.action==='refresh-preview') {
    const form=b.form, hint=b.nextElementSibling;
    if (form.elements.url.value!==form.elements.url.defaultValue) {
      hint.textContent='请先保存修改后的链接。';
      return;
    }
    const input={action:'refreshPreview',id:Number(form.dataset.id),revision:Number(form.dataset.revision)};
    b.disabled=true;
    try {
      await request('actions',input);
      hint.textContent='已排队，请保持一台新版完整模式采集器在线。';
      for (let i=0;i<36;i++) {
        await new Promise(resolve=>setTimeout(resolve,5000));
        if (!form.isConnected || !form.closest('dialog')?.open) return;
        const {preview}=await request('actions',{...input,check:true});
        if (preview==='pending') continue;
        if (preview!=='done') throw new Error('未能补图，原图已保留。');
        const img=form.querySelector('.drawer-preview img');
        if (img) img.src=img.src.split('?')[0]+'?v='+Date.now();
        hint.textContent='截图已更新。';
        return;
      }
      hint.textContent='仍在排队，请检查采集器后稍后重新打开。';
    } catch(error) { hint.textContent=error.message; }
    finally { b.disabled=false; }
    return;
  }
  if (d.action==='retry') return start();
  if (d.action==='logout') {
    try { await request('logout',{}); loginView(true); }
    catch (error) { notice(error.message); }
    return;
  }
  if (!state) return;
  if (d.action==='copy-code') {
    const field=$('#device-code');
    field.select();
    try { await navigator.clipboard.writeText(field.value); b.textContent='已复制'; }
    catch { b.textContent='请按 Ctrl+C 复制'; }
    return;
  }
  if (d.action==='reload-devices') return loadDevices();
  if (d.disable) {
    showDialog('#confirm', `<form id="disable-device" data-id="${esc(d.disable)}">
      <h2 id="confirm-title">停用「${esc(b.previousElementSibling.textContent)}」？</h2>
      <p>该电脑将失去采集权限。再次使用时需要重新授权。</p>
      <p class="error" role="alert"></p><div class="drawer-footer"><button type="button" data-action="close">取消</button>
      <button class="primary">确认停用</button></div></form>`);
    return;
  }
  if (d.action==='new') editResource();
  else if (d.action==='refresh-shared') await loadShared(sharedBefore);
  else if (d.action==='latest-shared') await loadShared();
  else if (d.before) await loadShared(Number(d.before));
  else if (d.review) {
    const job=sharedState?.jobs.find(item=>item.id===Number(d.review));
    if (job?.hasDraft&&!job.deleted) editResource({...job,
      screenshot:job.hasScreenshot?'/api/admin/shared/screenshots/' + job.id:null}, true);
  }
  else if (d.retryJob) {
    const job=sharedState?.jobs.find(item=>item.id===Number(d.retryJob));
    if (job?.state==='failed') showDialog('#confirm', `<form id="retry-job" data-id="${job.id}" data-retries="${job.retries}">
      <h2 id="confirm-title">重试采集</h2><p>重新排队采集「${esc(job.title)}」。再次生成简介可能产生模型费用。</p>
      <p class="error" role="alert"></p><div class="drawer-footer"><button type="button" data-action="close">取消</button>
      <button class="primary">确认重试</button></div></form>`);
  }
  else if (d.action==='close') b.closest('dialog').close();
  else if (d.action==='prev' || d.action==='next') { page+=d.action==='next'?1:-1; renderRows(); }
  else if (d.action==='deselect') { selected.clear(); renderRows(); }
  else if (d.edit) editResource(state.resources.find(r=>r.id===Number(d.edit)));
  else if (d.toggle) {
    const r=state.resources.find(item=>item.id===Number(d.toggle));
    await save({action:'bulk',operation:r.public?'private':'public',ids:[r.id]});
  }
  else if (d.restore) reviewBulk('restore',[Number(d.restore)]);
  else if (d.bulk) reviewBulk(d.bulk,[...selected]);
  else if (d.rename) editTaxon(Number(d.rename),'rename');
  else if (d.taxDelete) editTaxon(Number(d.taxDelete),'delete');
  else if (d.removeDomain) await save({action:'blocklist',operation:'remove',domain:d.removeDomain});
});
window.addEventListener('hashchange',navigate);
start();
