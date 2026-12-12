'use strict';
const {invalid, safeUrl} = require('./admin-store.cjs');

function sharedCatalog({url, key, email, password}) {
  if (![url, key, email, password].some(Boolean)) return null;
  const base = new URL(url);
  if (base.protocol !== 'https:' || base.pathname !== '/' || base.username || base.password ||
    base.search || base.hash || !key?.startsWith('sb_publishable_') || !email || !password) {
    throw new Error('请使用 HTTPS 项目根地址、publishable key 和审核账号。');
  }

  async function post(path, payload, token) {
    const headers = {apikey:key, 'Content-Type':'application/json', Accept:'application/json'};
    if (token) headers.Authorization = 'Bearer ' + token;
    let response;
    try {
      response = await fetch(new URL(path, base), {
        method:'POST', headers, body:JSON.stringify(payload), redirect:'error', signal:AbortSignal.timeout(8000),
      });
    } catch { invalid('暂时无法连接共享资源库。', 502); }
    return response;
  }
  let session, pending;
  async function accessToken() {
    if (session?.expires > Date.now()) return session.token;
    pending ??= (async () => {
      const response = await post('/auth/v1/token?grant_type=password', {email, password});
      if (!response.ok) invalid('共享审核账号无法登录。', 502);
      const value = await response.json();
      if (typeof value.access_token !== 'string' || !Number.isFinite(value.expires_in)) {
        invalid('共享审核账号返回的登录会话无效。', 502);
      }
      session = {token:value.access_token, expires:Date.now() + (value.expires_in - 30) * 1000};
      return session.token;
    })().finally(() => { pending = null; });
    return pending;
  }
  async function rpc(action, payload, reviewer=true) {
    const path = '/rest/v1/rpc/toolstack_' + action;
    const token = reviewer ? await accessToken() : null;
    let response = await post(path, payload, token);
    if (reviewer && response.status === 401) {
      if (session?.token === token) session = null;
      response = await post(path, payload, await accessToken());
    }
    if (!response.ok) {
      if (response.status === 403) invalid('共享项目未授予此账号审核权限。', 403);
      if (reviewer && [400,409].includes(response.status)) {
        const error = await response.json();
        if (error.code === '23505') invalid('名称或链接已存在。', 409);
        if (error.code === '23503') invalid(action === 'library_taxon' ?
          '该分类仍被资源使用，请先转移资源。' : '分类已变化，请刷新后重试。', 409);
        if (['22023','23502','23514'].includes(error.code)) invalid('请检查字段格式和分类。');
      }
      invalid('暂时无法读取或更新共享资源库。', 502);
    }
    return response.json();
  }
  return {
    state: before => rpc('review_state', {p_before:before}),
    async library() {
      const state = await rpc('library_state', {});
      return {...state, shared:true, collection:[], resources:state.resources.map(({hasScreenshot, ...r}) => ({
        ...r, screenshot:hasScreenshot ? '/api/admin/shared/screenshots/' + r.id : null,
      }))};
    },
    catalog: () => rpc('shared_catalog', {}, false),
    async screenshot(id, reviewer) {
      const encoded = await rpc('shared_screenshot', {p_job_id:id}, reviewer);
      return encoded ? Buffer.from(encoded, 'base64') : null;
    },
    async mutate(input) {
      if (input.action === 'blocklist') {
        const domain = typeof input.domain === 'string' ? input.domain.trim().toLowerCase() : '';
        const labels = domain.split('.');
        if (domain.length > 253 || labels.length < 2 ||
          !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
          !['add','remove'].includes(input.operation)) invalid('请输入完整域名，例如 example.com。');
        if (!await rpc('shared_blocklist', {p_domain:domain, p_add:input.operation === 'add'})) {
          invalid('共享名单已变更，请刷新后查看。', 409);
        }
        return;
      }
      if (input.action === 'sharedRetry') {
        if (!Number.isSafeInteger(input.id) || input.id < 1) invalid('采集任务编号无效。');
        if (!Number.isSafeInteger(input.retries) || input.retries < 0) invalid('任务重试状态无效。');
        const status = await rpc('retry_collection', {p_job_id:input.id, p_retries:input.retries});
        if (status === 'blocked') invalid('该域名已被共享 Blocklist 拦截。', 409);
        if (status !== 'queued') invalid('任务状态已变化，请刷新记录。', 409);
        return;
      }
      if (input.action === 'bulk') {
        if (!Array.isArray(input.ids) || !input.ids.length || input.ids.length > 5000 ||
          !input.ids.every(id => Number.isSafeInteger(id) && id > 0)) invalid('请选择有效资源。');
        if (!await rpc('library_bulk', {p_ids:[...new Set(input.ids)], p_operation:input.operation,
          p_purpose:input.purpose || null, p_form:input.form || null})) {
          invalid('资源状态已变化，请刷新后重试。', 409);
        }
        return;
      }
      if (input.action === 'taxonomy') {
        if (!await rpc('library_taxon', {p_operation:input.operation, p_id:input.id ?? null,
          p_kind:input.kind ?? null, p_name:input.name ?? null})) invalid('分类已变化，请刷新后重试。', 409);
        return;
      }
      if (input.action === 'settings') {
        if (typeof input.defaultPublic !== 'boolean') invalid('设置无效。');
        await rpc('library_settings', {p_default_public:input.defaultPublic});
        return;
      }
      if (!['resource','sharedReview'].includes(input.action)) invalid('未知操作。');
      const trim = value => typeof value === 'string' ? value.trim() : '';
      const name = trim(input.name), description = trim(input.description), url = safeUrl(trim(input.url));
      const tags = [...new Set(trim(input.tags).split(/[,，]/).map(tag => tag.trim()).filter(Boolean))];
      if (!name || name.length > 100 || !description || description.length > 160 || !url || url.length > 2048 ||
        !trim(input.purpose) || !trim(input.form) ||
        tags.length > 6 || tags.some(tag => tag.length > 24) || typeof input.public !== 'boolean' ||
        (input.id !== null && (!Number.isSafeInteger(input.id) || input.id < 1 ||
          !Number.isSafeInteger(input.revision) || input.revision < 0))) invalid('请检查资源字段和公开设置。');
      if (!await rpc('library_save', {p_id:input.id, p_revision:input.revision ?? null, p_url:url, p_name:name,
        p_description:description, p_purpose:input.purpose, p_form:input.form, p_tags:tags, p_public:input.public,
        p_clear_screenshot:input.clearScreenshot === true})) {
        invalid('草稿已被更新，请刷新后再编辑。', 409);
      }
    },
  };
}
module.exports = {sharedCatalog};
