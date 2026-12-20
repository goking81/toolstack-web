import catalog from './shared-catalog.cjs';

// 只访问固定的公开 API，绝不转发设备会话、用户令牌或跟随跳转。
export async function readPublicStars(login) {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(login)) throw new Error('GitHub 用户名无效');
  const repos = new Map();
  for (let page = 1; page <= 5; page++) {
    const response = await fetch('https://api.github.com/users/' + login +
      '/starred?sort=created&direction=desc&per_page=100&page=' + page, {
      headers:{Accept:'application/vnd.github+json','User-Agent':'ToolStack-Stars/1.0'},
      redirect:'manual', signal:AbortSignal.timeout(12000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const error = new Error('GitHub Stars HTTP ' + response.status);
      if ([403,429].includes(response.status)) {
        const delay = Number(response.headers.get('retry-after'));
        const reset = Number(response.headers.get('x-ratelimit-reset')) - Math.floor(Date.now()/1000);
        const wait = delay || (response.headers.get('x-ratelimit-remaining') === '0' ? reset : 0);
        if (Number.isSafeInteger(wait)) error.retry = Math.max(900, Math.min(604800, wait));
      }
      throw error;
    }
    const rows = await response.json();
    if (!Array.isArray(rows) || rows.length > 100) throw new Error('GitHub 列表格式异常');
    for (const row of rows) {
      if (row?.private === true) continue;
      const name = typeof row?.full_name === 'string' ? row.full_name.toLowerCase() : '';
      const stars = row?.stargazers_count;
      if (row?.private !== false || !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_.-]{1,100}$/.test(name)
          || ['.','..'].includes(name.split('/')[1]) || !Number.isInteger(stars) || stars < 0 || stars > 999999999) {
        throw new Error('GitHub 仓库数据异常');
      }
      repos.set(name, {url:'https://github.com/' + name, stars});
    }
    if (rows.length < 100) break;
  }
  return [...repos.values()];
}

export async function syncCloudStars(env) {
  if (!env.TOOLSTACK_STARS) return {status:'disabled'};
  const {login, email, password} = JSON.parse(env.TOOLSTACK_STARS);
  if (typeof login !== 'string' || !/^win-[a-f0-9-]{36}@toolstack\.example$/.test(email)
      || !/^[a-f0-9]{64}$/.test(password)) throw new Error('请配置独立的 Stars 采集设备');
  const db = catalog.sharedCatalog({
    url:env.TOOLSTACK_SUPABASE_URL, key:env.TOOLSTACK_SUPABASE_PUBLISHABLE_KEY, email, password,
  });
  return db.syncStars(login, readPublicStars);
}
