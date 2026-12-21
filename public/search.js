'use strict';
(function (root) {
  const normalize = s => String(s).normalize('NFKC').toLocaleLowerCase().trim();
  // 目录按仓库首页归类，保留 fromStars 记录实际采集来源。
  const githubRepo = /^https?:\/\/(?:www\.)?github\.com\/([a-z0-9-]+)\/[a-z0-9_.-]+\/?(?:[?#].*)?$/i;
  const nonOwners = new Set('settings topics orgs users teams marketplace collections features sponsors explore search notifications login apps enterprise enterprises organizations account security codespaces site contact dashboard'.split(' '));
  function isProject(r) {
    if (r.fromStars) return true;
    const match = githubRepo.exec(r.url);
    return !!match && !nonOwners.has(match[1].toLowerCase());
  }
  function index(resources) {
    return resources.map(r=>({r,project:isProject(r),text:normalize([r.name,r.url,r.description,r.purpose,r.form,...r.tags].join(' '))}));
  }
  function search(entries,{query='',purpose='',form='',sort='latest',source='all'}={}) {
    const terms=normalize(query).replace(/^https?:\/\/(?:www\.)?(?=\S)/,'').split(/\s+/).filter(Boolean);
    const found=entries.filter(({r,project,text})=>
      (source==='all'||(source==='stars')===project) &&
      (!purpose||r.purpose===purpose)&&(!form||r.form===form)&&terms.every(t=>text.includes(t))
    ).map(e=>e.r);
    if(sort==='name') found.sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
    else if(sort==='stars') found.sort((a,b)=>b.stars-a.stars||b.created-a.created);
    else found.sort((a,b)=>b.created-a.created);
    return found;
  }
  const api = {index, search, normalize, isProject};
  if (typeof module !== 'undefined') module.exports = api;
  else root.TS = api;
})(typeof window === 'undefined' ? globalThis : window);
