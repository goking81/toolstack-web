'use strict';
const {randomBytes, scrypt, scryptSync, timingSafeEqual} = require('node:crypto');
const {promisify} = require('node:util');
const {invalid} = require('./admin-store.cjs');
const derive = promisify(scrypt);

const cookieName = 'toolstack_admin';
const lifetime = 8 * 60 * 60;
const maxBody = 128 * 1024;

async function readJson(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    invalid('请求必须使用 JSON。', 415);
  }
  if (Number(req.headers['content-length']) > maxBody) invalid('请求过大。', 413);
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size += chunk.length;
    if (size > maxBody) { req.resume(); invalid('请求过大。', 413); }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { invalid('请求格式无效。', 400); }
}

function createAdminAuth(password) {
  if (password !== undefined && (typeof password !== 'string' || password.length < 12 || password.length > 128)) {
    throw new Error('管理员口令长度必须为 12 到 128 个字符。');
  }
  const salt = randomBytes(16);
  const expected = password === undefined ? null : scryptSync(password, salt, 64);
  const sessions = new Map();
  let attemptCount = 0;
  let attemptWindow = 0;

  const tokenFrom = req => (req.headers.cookie ?? '').match(/(?:^|;\s*)toolstack_admin=([a-f0-9]{64})(?:;|$)/)?.[1];
  const valid = req => {
    const token = tokenFrom(req);
    const expiry = sessions.get(token);
    if (expiry > Date.now()) return true;
    sessions.delete(token);
    return false;
  };
  const cookie = (token, age) =>
    cookieName + '=' + token + '; Path=/api/admin/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + age;
  async function login(req, res) {
    if (!expected) invalid('本机管理员尚未配置。', 503);
    const now = Date.now();
    if (now >= attemptWindow) {
      attemptWindow = now + 60_000;
      attemptCount = 0;
    }
    if (++attemptCount > 10) {
      res.setHeader('Retry-After', String(Math.ceil((attemptWindow - now) / 1000)));
      invalid('尝试次数过多，请稍后再登录。', 429);
    }
    const body = await readJson(req);
    if (typeof body?.password !== 'string' || body.password.length > 128 ||
        !timingSafeEqual(await derive(body.password, salt, 64), expected)) {
      invalid('管理员口令不正确。', 401);
    }
    attemptCount = 0;
    sessions.delete(tokenFrom(req));
    for (const [token, expiry] of sessions) if (expiry <= now) sessions.delete(token);
    if (sessions.size >= 16) sessions.delete(sessions.keys().next().value);
    const token = randomBytes(32).toString('hex');
    sessions.set(token, Date.now() + lifetime * 1000);
    res.setHeader('Set-Cookie', cookie(token, lifetime));
  }
  function logout(req, res) {
    sessions.delete(tokenFrom(req));
    res.setHeader('Set-Cookie', cookie('', 0));
  }
  return {configured:!!expected, valid, login, logout};
}
module.exports = {createAdminAuth, readJson};
