'use strict';
const {Buffer} = require('node:buffer');
const {catalogIndex, invalid, safeUrl} = require('./catalog-common.cjs');

function sharedCatalog({url, key, email, password, reviewerToken}) {
  const web = reviewerToken !== undefined;
  if (!web && ![url, key, email, password].some(Boolean)) return null;
  const base = new URL(url);
  if (base.protocol !== 'https:' || base.pathname !== '/' || base.username || base.password ||
    base.search || base.hash || !key?.startsWith('sb_publishable_') || !email || (!web && !password)) {
    throw new Error('请使用 HTTPS 项目根地址、publishable key 和审核账号。');
  }

  async function request(path, payload, token, method = payload === undefined ? 'GET' : 'POST') {
    const headers = {apikey:key, 'Content-Type':'application/json', Accept:'application/json'};
    if (token) headers.Authorization = 'Bearer ' + token;
    let response;
    try {
      response = await fetch(new URL(path, base), {
        method, headers, body:JSON.stringify(payload),
        // Workers 仅支持 manual 或 follow，拒绝跳转，避免转发口令与授权头。
        redirect:'manual', signal:AbortSignal.timeout(path.startsWith('/functions/') ? 30000 : 8000),
      });
    } catch { invalid('暂时无法连接共享资源库。', 502); }
    return response;
  }

  async function signIn(secret) {
    const response = await request('/auth/v1/token?grant_type=password', {email, password:secret});
    if (web && [400,401,403,422].includes(response.status)) invalid('管理员口令不正确。', 401);
    if (web && response.status === 429) invalid('尝试次数过多，请稍后再登录。', 429);
    if (!response.ok) invalid('共享审核账号无法登录。', 502);
    const value = await response.json();
    if (typeof value.access_token !== 'string' || !value.access_token ||
        !Number.isFinite(value.expires_in) || value.expires_in <= 30) {
      invalid('共享审核账号返回的登录会话无效。', 502);
    }
    return {token:value.access_token, ttl:value.expires_in - 30};
  }

  // 本机预览可用服务端口令重登，线上每个请求只使用当前浏览器的会话。
  let session, pending;
  async function accessToken() {
    if (web) {
      if (!reviewerToken) invalid('请先登录。', 401);
      return reviewerToken;
    }
    if (session?.expires > Date.now()) return session.token;
    pending ??= signIn(password).then(({token, ttl}) => {
      session = {token, expires:Date.now() + ttl * 1000};
      return token;
    }).finally(() => { pending = null; });
    return pending;
  }
  async function rpc(action, payload, reviewer=true) {
    const path = '/rest/v1/rpc/toolstack_' + action;
    const token = reviewer ? await accessToken() : null;
    let response = await request(path, payload, token);
    if (reviewer && response.status === 401) {
      if (web) invalid('登录已失效。', 401);
      if (session?.token === token) session = null;
      response = await request(path, payload, await accessToken());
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
    signIn,
    async syncStars(login, read) {
      try {
        const lease = await rpc('claim_stars', {p_login:login});
        if (lease.status === 'idle') return lease;
        if (lease.status !== 'claimed' || !lease.token) throw new Error('无法领取 Stars 同步，请核对绑定账号');
        // 与 Windows 共用占用锁和去重逻辑。分页失败时不提交前几页。
        const batch = {p_token:lease.token, p_interval:60, p_items:null, p_retry_seconds:null};
        try {
          batch.p_items = await read(login);
        } catch (error) {
          batch.p_retry_seconds = error.retry ?? null;
          await rpc('finish_stars', batch);
          throw error;
        }
        const result = await rpc('finish_stars', batch);
        if (result?.status !== 'completed') throw new Error('Stars 提交未完成');
        return result;
      } finally {
        if (session) await request('/auth/v1/logout?scope=local', {}, session.token).catch(() => {});
      }
    },
    devices: () => rpc('devices', {}),
    async manageDevice(input) {
      if (input?.operation === 'disable') {
        if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(input.id)) invalid('设备编号无效。');
        if (!await rpc('disable_collector', {p_id:input.id})) invalid('设备已经停用。', 409);
        return {ok:true};
      }
      const name = typeof input?.name === 'string' ? input.name.trim() : '';
      if (input?.operation !== 'issue' || !name || name.length > 40 || /[\x00-\x1f]/.test(name)) invalid('请填写设备名称。');
      const reply = await request('/functions/v1/issue-device', {name}, await accessToken());
      if (reply.status === 409) invalid('这个名称已被使用，请换一个名称或先停用旧设备。', 409);
      if (reply.status === 429) invalid('请求过于频繁，请稍后再试。', 429);
      if (!reply.ok) invalid('未取得授权码，请刷新设备列表后再试。', 502);
      const {code} = await reply.json();
      if (!/^[a-zA-Z0-9_-]{40,128}$/.test(code)) invalid('授权码格式有误。', 502);
      return {code};
    },
    async activateDevice(input) {
      const {code, password} = input ?? {};
      if (typeof code !== 'string' || !/^[a-zA-Z0-9_-]{40,128}$/.test(code) ||
          typeof password !== 'string' || !/^[0-9a-f]{64}$/.test(password)) invalid('设备激活信息有误。', 400);
      const reply = await request('/auth/v1/verify', {type:'email', token_hash:code});
      if (!reply.ok) invalid('授权码无效、已使用或已过期。', 401);
      const {access_token:token, user} = await reply.json();
      // 只有本站签发的采集账号才允许设置设备口令。审核会话不能通过此入口换取。
      if (!token || !/^win-[0-9a-f-]{36}@toolstack\.example$/.test(user?.email)) invalid('授权码不属于采集设备。', 403);
      try {
        const check = await request('/rest/v1/rpc/toolstack_collection_taxonomy', {}, token);
        if (!check.ok) invalid('该设备未登记或已停用。', 403);
        const updated = await request('/auth/v1/user', {password}, token, 'PUT');
        if (!updated.ok) invalid('设备激活失败，请停用此次登记后重新申请。', 502);
        return {url:base.origin, key, email:user.email};
      } finally {
        // 密码已在本机生成，兑换会话不再用于日常登录。
        await request('/auth/v1/logout?scope=local', {}, token).catch(() => {});
      }
    },
    async authenticated() {
      if (!reviewerToken) return false;
      // 退出后的 JWT 可能尚未过期，继续向 Auth 核对会话是否有效。
      const response = await request('/auth/v1/user', undefined, reviewerToken);
      if ([400,401,403].includes(response.status)) return false;
      if (!response.ok) invalid('暂时无法核实登录状态。', 502);
      return (await response.json()).email === email;
    },
    async signOut() {
      if (!reviewerToken) return;
      const response = await request('/auth/v1/logout?scope=local', {}, reviewerToken);
      if (!response.ok && ![401,403,404].includes(response.status)) invalid('暂时无法退出，请重试。', 502);
    },
    state: before => rpc('review_state', {p_before:before}),
    async library() {
      const state = await rpc('library_state', {});
      return {...state, shared:true, collection:[], resources:state.resources.map(({hasScreenshot, ...r}) => ({
        ...r, screenshot:hasScreenshot ? '/api/admin/shared/screenshots/' + r.id : null,
      }))};
    },
    async catalog() {
      const rows = await rpc('shared_catalog', {}, false);
      return catalogIndex(rows.map(({hasScreenshot, ...r}) => ({
        ...r, url:safeUrl(r.url), screenshot:hasScreenshot ? '/shared/screenshots/' + r.id : null,
      })).filter(r => r.url), false);
    },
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
      if (input.action === 'refreshPreview') {
        if (!Number.isSafeInteger(input.id) || input.id < 1 || !Number.isSafeInteger(input.revision) || input.revision < 0)
          invalid('资源编号或版本无效。');
        const params={item:input.id,ver:input.revision};
        if (input.check === true) return {preview:await rpc('refresh_preview',{...params,op:'status'})};
        if (!await rpc('refresh_preview',{...params,op:'request'}))
          invalid('无法补图，请检查资源是否已修改、被屏蔽或正在排队。',409);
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
