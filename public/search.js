'use strict';
(function (root) {
  const normalize = s => String(s).normalize('NFKC').toLocaleLowerCase().trim();
  function index(resources) {
    return resources.map(r=>({r,text:normalize([r.name,r.url,r.description,r.purpose,r.form,...r.tags].join(' '))}));
  }
  function search(entries,{query='',purpose='',form='',sort='latest',source='all'}={}) {
    const terms=normalize(query).replace(/^https?:\/\/(?:www\.)?(?=\S)/,'').split(/\s+/).filter(Boolean);
    const found=entries.filter(({r,text})=>
      (source==='all'||(source==='stars')===Boolean(r.fromStars)) &&
      (!purpose||r.purpose===purpose)&&(!form||r.form===form)&&terms.every(t=>text.includes(t))
    ).map(e=>e.r);
    if(sort==='name') found.sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
    else if(sort==='stars') found.sort((a,b)=>b.stars-a.stars||b.created-a.created);
    else found.sort((a,b)=>b.created-a.created);
    return found;
  }
  const api = {index, search, normalize};
  if (typeof module !== 'undefined') module.exports = api;
  else root.TS = api;
})(typeof window === 'undefined' ? globalThis : window);
