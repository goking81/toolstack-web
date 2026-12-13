// 新设备只获得采集权限。建号密钥只在 Supabase 服务端读取。
export async function issueDevice(req: Request) {
  const deny = (status: number) => new Response(null, {status});
  const authorization = req.headers.get('Authorization') || '';
  if (req.method !== 'POST' || !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(authorization)) return deny(401);
  const base = Deno.env.get('SUPABASE_URL')!;
  const key = JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '{}').default;
  if (!base || !key) return deny(503);
  const asUser = (path: string, data?: unknown) => fetch(base + path, {
    method:data === undefined ? 'GET' : 'POST', redirect:'error',
    headers:{apikey:key, Authorization:authorization, 'Content-Type':'application/json'},
    body:JSON.stringify(data), signal:AbortSignal.timeout(8000),
  });
  // 独立验证实时会话和数据库审核权限，直接访问函数时同样生效。
  const session = await asUser('/auth/v1/user');
  if (!session.ok) return deny(401);
  await session.body?.cancel();
  const devices = await asUser('/rest/v1/rpc/toolstack_devices', {});
  if (!devices.ok) return deny(403);
  const list = await devices.json();
  if (!Array.isArray(list)) return deny(409);
  const {name} = await req.json().catch(() => ({})) || {};
  if (typeof name !== 'string' || !name.trim() || name.length > 40 || /[\x00-\x1f]/.test(name)) return deny(400);
  if (list.some(d => d.name === name.trim())) return deny(409);
  const secret = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}').default;
  if (!secret) return deny(503);
  const email = 'win-' + crypto.randomUUID() + '@toolstack.example';
  const response = await fetch(base+'/auth/v1/admin/generate_link', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
    headers:{apikey:secret, 'Content-Type':'application/json'},
    body:JSON.stringify({type:'magiclink', email}),
  });
  if (!response.ok) return deny(response.status === 429 ? 429 : 502);
  const account = await response.json();
  if (account.email !== email || !account.id || !account.hashed_token) return deny(502);
  const added = await asUser('/rest/v1/rpc/toolstack_register_collector', {p_id:account.id,p_name:name.trim()});
  if (added.status === 409) return deny(409);
  if (!added.ok || await added.json() !== true) return deny(502);
  return Response.json({code:account.hashed_token}, {headers:{'Cache-Control':'no-store'}});
}

if (typeof Deno !== 'undefined') Deno.serve(issueDevice);
