'use strict';
const {Buffer} = require('node:buffer');
const purposes = ['办公效率', '视觉创作', '编程开发', '知识学习', '声音与视频', '灵感资源'];
const forms = ['网站', '开源项目', '桌面应用', '浏览器扩展', 'Skill', 'API / MCP'];

function invalid(message, status=422) {
  throw Object.assign(new Error(message), {status});
}
function safeUrl(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function catalogIndex(resources, preview) {
  const ordered = (field, defaultOrder) => {
    const found = new Set(resources.map(r => r[field]));
    return [...defaultOrder.filter(value => found.delete(value)), ...found];
  };
  return {preview, resources, purposes:ordered('purpose', purposes), forms:ordered('form', forms)};
}

const maxBody = 128 * 1024;

async function readJson(headers, chunksIn) {
  if (!/^application\/json(?:\s*;|$)/i.test(headers['content-type'] ?? '')) {
    invalid('请求必须使用 JSON。', 415);
  }
  if (Number(headers['content-length']) > maxBody) invalid('请求过大。', 413);
  let size = 0;
  const chunks = [];
  for await (const chunk of chunksIn ?? []) {
    size += chunk.length;
    if (size > maxBody) invalid('请求过大。', 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { invalid('请求格式无效。', 400); }
}

module.exports = {purposes, forms, invalid, safeUrl, catalogIndex, readJson};
