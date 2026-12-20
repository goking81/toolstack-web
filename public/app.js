'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const measure = new URLSearchParams(location.search).has('measure');
let route, entries=null, purposes=[], forms=[], preview=false, loading=false, loadFailed=false;
let query='', purpose='', form='', sort='latest', limit=24, searchVersion=0, source='all';
const directories = {all:'全部资源', sites:'网站收藏', stars:'GitHub Stars'};
let sites=[];

function go() {
  ++searchVersion;
  route = location.hash === '#about' ? 'about' : 'library';
  source = location.hash === '#stars' ? 'stars' : location.hash === '#sites' ? 'sites' : 'all';
  $('#sidebar').hidden = route==='about';
  query=''; purpose=''; form=''; sort='latest'; limit=24;
  renderSidebar();
  renderPage();
  document.querySelectorAll('.topbar nav a').forEach(a => {
    const active = a.hash === '#' + route;
    a.classList.toggle('active', active);
    if (active) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  document.title = (route === 'about' ? '关于土司' : '资源库') + ' · ToolStack 土司';
  window.scrollTo(0, 0);
}

let catalogText=null;
async function loadCatalog() {
  if (loading) return;
  loading=true;
  if (!entries) { loadFailed=false; renderPage(); }
  try {
    let response = await fetch('/api/resources');
    if ([502,503,504].includes(response.status)) response = await fetch('/api/resources');
    if (!response.ok) throw new Error('读取资源失败');
    const text = await response.text();
    if (text===catalogText) return;
    const catalog = JSON.parse(text);
    const index = TS.index(catalog.resources);
    sites = index.filter(e=>!e.r.fromStars);
    purposes = catalog.purposes.filter(v=>sites.some(e=>e.r.purpose===v));
    forms = catalog.forms.filter(v=>sites.some(e=>e.r.form===v));
    preview = catalog.preview;
    entries = index;
    catalogText = text;
    if (!purposes.includes(purpose)) purpose='';
    if (!forms.includes(form)) form='';
  } catch {
    if (entries) return;
    loadFailed=true;
  } finally {
    loading=false;
  }
  renderSidebar();
  if (route==='library' && $('#cards')) updateResults();
  else renderPage();
}

const icons=['▦','◈','⌘','▤','♫','✧'];
function filterGroup(title,values,dim) {
  const selected = dim==='purpose' ? purpose : form;
  const all = dim==='purpose' ? '全部用途' : '全部形态';
  return `<section><div class="aside-label">${title}</div>${['',...values].map((v,i)=>
    `<button class="side-item" data-dim="${dim}" data-value="${esc(v)}" aria-pressed="${source==='sites'&&selected===v}"><span class="ico" aria-hidden="true">${icons[i%icons.length]}</span>${esc(v||all)}${v?`<small>${sites.filter(e=>e.r[dim]===v).length}</small>`:''}</button>`
  ).join('')}</section>`;
}
function renderSidebar() {
  if (!entries) {
    $('#sidebar').innerHTML='';
    return;
  }
  const open = $('#sidebar details')?.open ?? !matchMedia('(max-width:720px)').matches;
  const counts={all:entries.length,sites:sites.length,stars:entries.length-sites.length};
  const folderIcons={all:'▦',sites:'▤',stars:'★'};
  const folders=Object.entries(directories).map(([key,label])=>
    `<button class="side-item" data-source="${key}" aria-pressed="${source===key}"><span class="ico" aria-hidden="true">${folderIcons[key]}</span>${label}<small>${counts[key].toLocaleString()}</small></button>`
  ).join('');
  $('#sidebar').innerHTML = `<nav class="directories" aria-label="收藏目录">${folders}</nav>
    ${sites.length?`<details ${open?'open':''}><summary class="mobile-filter">网站分类 · ${esc(purpose||'全部用途')} / ${esc(form||'全部形态')}</summary><div class="filter-content">${filterGroup('网站用途',purposes,'purpose')}${filterGroup('网站形态',forms,'form')}</div></details>`:''}
    <p class="side-note">精心收集，随手找到。<br><span class="dot">●</span> ${entries.length.toLocaleString()} 个公开${preview?'示例':''}资源</p>`;
}
function searchBox(){return `<div class="search"><span class="search-icon" aria-hidden="true">⌕</span><input id="search" type="search" value="${esc(query)}" aria-label="搜索全部公开资源" placeholder="搜索名称、简介、分类或标签…" autocomplete="off"><button data-action="clear-search" aria-label="清空搜索">×</button></div>`;}
function sorts(){return `<select id="sort" aria-label="排序方式">${[['latest','最近收录'],['name','名称 A–Z'],['stars','星标数从高到低']].map(([v,label])=>`<option value="${v}" ${sort===v?'selected':''}>${label}</option>`).join('')}</select>`;}
function renderPage() {
  const main = $('#main');
  if (route === 'about') {
    main.innerHTML = '<div class="about"><div class="eyebrow">ABOUT TOOLSTACK</div><h1>留住好工具，也留住好想法。</h1><p>ToolStack 土司是一座个人工具资源库。用清楚的分类和随手可用的搜索，把收藏变成真正用得上的工具栈。</p><a class="inline-link" href="#library">返回资源库 →</a></div>';
    return;
  }
  const unavailable = loadFailed
    ? '<div class="empty"><p role="alert">资源暂时无法读取，请重试。</p><button data-action="retry">重新加载</button></div>'
    : '<p role="status">正在读取资源…</p>';
  main.innerHTML=`<section class="banner"><div><div class="eyebrow">TOOLSTACK / TOOL BOX</div><h1>好工具，值得被收藏。</h1><p>把灵感收入土司，让每一次寻找都有答案。</p></div><div class="banner-symbol"><img class="pixel-toast" src="assets/pixel-toast.svg" alt="像素土司"></div></section>${!entries ? unavailable : `<div class="page-head">${searchBox()}</div><div class="toolbar"><span id="result-count" class="count" aria-live="polite" aria-atomic="true"></span><div id="chips" class="chips"></div><span class="spacer"></span>${sorts()}</div><div id="cards" class="grid"></div><div id="more" class="more-row"></div>`}`;
  if (entries) updateResults();
}
function thumb(r) {
  const kind = r.fromStars || /^https:\/\/github\.com\/[^/]+\/[^/?#]+\/?$/i.test(r.url) ? '项目预览' : '网站真实截图';
  return r.screenshot
    ? `<div class="thumb"><img loading="lazy" decoding="async" src="${esc(r.screenshot)}" alt="${esc(r.name)} ${kind}"></div>`
    : `<div class="thumb" aria-label="${esc(r.name)} 预览待补"><span class="placeholder-symbol" aria-hidden="true">▧</span><small>预览图待补 · 素材占位</small></div>`;
}
function updateResults(started) {
  const version = ++searchVersion;
  const begin = performance.now();
  const results = TS.search(entries, {query, purpose, form, sort, source});
  const matchMs = performance.now() - begin;
  $('#result-count').textContent=`${source==='all'?'':directories[source]+' · '}${results.length.toLocaleString()} 个资源`;
  $('#search').setAttribute('aria-label',source==='all'?'搜索全部公开资源':'搜索'+directories[source]);
  $('#search').placeholder = source==='stars' ? '搜索 GitHub Stars 项目…' : source==='sites' ? '搜索网站收藏…' : '搜索名称、简介、分类或标签…';
  $('#chips').innerHTML=[['purpose',purpose],['form',form]].filter(([,v])=>v).map(([d,v])=>`<button class="chip" data-dim="${d}" data-value="" aria-label="移除${esc(v)}筛选">${esc(v)} ×</button>`).join('');
  if (!entries.length) {
    $('#cards').innerHTML='<div class="empty panel"><h3>还没有公开的工具</h3><p class="muted">第一批工具正在整理中，欢迎稍后再来。</p></div>';
    $('#more').replaceChildren();
    return;
  }
  $('#cards').innerHTML=results.length?results.slice(0,limit).map(r=>`<a class="card" href="${esc(r.url)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(r.name)}，新标签打开" title="${esc(r.description)}">${thumb(r)}<h2>${esc(r.name)}</h2><p>${esc(r.description)}</p></a>`).join(''):`<div class="empty"><h3>没有找到匹配的工具</h3><p class="muted">试试更短的关键词，多个词用空格分隔（如：视频 剪辑）；也可清除分类筛选。</p><button data-action="reset-filters">清除全部条件</button></div>`;
  $('#more').innerHTML=`${limit<results.length?'<button data-action="more">加载更多 <span aria-hidden="true">↓</span></button>':''}<p>已显示 ${Math.min(limit,results.length)} / ${results.length.toLocaleString()} 项 · ${limit>=results.length?'已全部显示':'每次加载 24 项'}</p>`;

  if (measure && started !== undefined) {
    // 双动画帧是结果绘制的代理值，测量数据只在显式开启时记录。
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (version !== searchVersion) return;
      document.body.dataset.lastSearch = JSON.stringify({query, matchMs, paintMs:performance.now()-started});
    }));
  }
}

function inputSearch(event) {
  if (event.target.id !== 'search' || event.isComposing) return;
  const now = performance.now();
  query = event.target.value;
  limit = 24;
  updateResults(event.timeStamp > 0 && event.timeStamp <= now ? event.timeStamp : now);
}
document.addEventListener('input', inputSearch);
document.addEventListener('compositionend', inputSearch);
document.addEventListener('change', event => {
  if (event.target.id !== 'sort') return;
  sort = event.target.value;
  limit = 24;
  updateResults();
});

function clearSearch() {
  $('#search').value = query = '';
  limit = 24;
  updateResults();
  $('#search').focus();
}

function selectDirectory(next) {
  source=next;
  limit=24;
  history.replaceState(null,'',source==='all'?'#library':'#'+source);
  renderSidebar();
  updateResults();
}

document.addEventListener('click', event => {
  if (event.target.closest('.skip')) {
    event.preventDefault();
    $('#main').focus();
    return;
  }
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.source) {
    purpose = form = '';
    selectDirectory(button.dataset.source);
    $('#sidebar [data-source="'+source+'"]').focus();
  } else if (button.dataset.dim) {
    const {dim, value} = button.dataset;
    if (dim === 'purpose') purpose = value;
    else form = value;
    selectDirectory('sites');
    const next = [...document.querySelectorAll('#sidebar [data-dim]')].find(b => b.dataset.dim === dim && b.dataset.value === value);
    (next?.getClientRects().length ? next : $('#search'))?.focus();
  } else if (button.dataset.action === 'clear-search') {
    clearSearch();
  } else if (button.dataset.action === 'reset-filters') {
    purpose = form = '';
    query = $('#search').value = '';
    selectDirectory('all');
    $('#search').focus();
  } else if (button.dataset.action === 'more') {
    const firstNew = limit;
    limit += 24;
    updateResults();
    document.querySelectorAll('.card')[firstNew]?.focus();
  } else if (button.dataset.action === 'retry') {
    loadCatalog();
  }
});
document.addEventListener('keydown', event => {
  const search = $('#search');
  if (!search) return;
  if (event.key === '/' && !['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName)) {
    event.preventDefault();
    search.focus();
  }
  if (event.key === 'Escape' && !event.isComposing && document.activeElement === search) clearSearch();
});
document.addEventListener('error', event => {
  if (event.target.tagName !== 'IMG') return;
  const box = event.target.closest('.thumb');
  if (!box) return;
  const img = event.target;
  if (!img.dataset.retried) {
    img.dataset.retried='1';
    setTimeout(()=>{ if (img.isConnected) img.src=img.src; },600);
    return;
  }
  box.innerHTML = '<span class="placeholder-symbol" aria-hidden="true">▧</span><small>预览图暂时无法加载</small>';
}, true);

window.addEventListener('hashchange', go);
// 从收藏页或后台切回时同步目录，保留正在输入的搜索词、排序和已加载页数。
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) loadCatalog();
});
window.addEventListener('pageshow', event => { if (event.persisted) loadCatalog(); });
go();
loadCatalog();
