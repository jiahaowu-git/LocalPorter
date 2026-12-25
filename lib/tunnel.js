/**
 * 隧道辅助：从 tunnel 程序的输出里提取公网地址、查找可执行文件。
 * 零依赖，供 server.js 与测试共用。
 */
import fs from 'node:fs';
import path from 'node:path';

const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

// 通用解析时忽略这些“不是隧道地址”的主机
const IGNORE_HOSTS = new Set([
  'localhost', '127.0.0.1', '0.0.0.0', '::1',
  'trycloudflare.com', 'api.trycloudflare.com',
  'cloudflare.com', 'www.cloudflare.com', 'developers.cloudflare.com',
  'github.com', 'www.github.com',
  'localhost.run', 'admin.localhost.run', 'www.localhost.run', 'blog.localhost.run', 'docs.localhost.run',
  'ngrok.com', 'www.ngrok.com', 'dashboard.ngrok.com', 'ngrok.io',
  'serveo.net', 'www.serveo.net',
  'tailscale.com', 'login.tailscale.com',
]);

export function stripAnsi(text) {
  return String(text || '').replace(ANSI_RE, '');
}

/**
 * 从隧道程序的输出中提取公网地址。
 * kind:
 *   'cloudflared' -> 只认 https://<slug>.trycloudflare.com（排除 api.trycloudflare.com）
 *   'ssh'         -> 只认 localhost.run 分配的 https://<...>.lhr.life
 *   'cmd'         -> 通用：取最后一个非本机、非文档的 http(s) 地址（优先 https）
 */
export function extractTunnelUrl(text, kind = 'cloudflared') {
  const clean = stripAnsi(text);

  if (kind === 'cloudflared') {
    const matches = clean.match(/https:\/\/(?!api\.)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.trycloudflare\.com/gi) || [];
    return matches.length ? matches[matches.length - 1].toLowerCase() : null;
  }

  if (kind === 'ssh') {
    const matches = clean.match(/https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.lhr\.life/gi) || [];
    return matches.length ? matches[matches.length - 1].toLowerCase() : null;
  }

  // 通用解析
  const rawUrls = clean.match(/https?:\/\/[^\s"'<>|]+/gi) || [];
  const usable = [];
  for (const raw of rawUrls) {
    const cleaned = raw.replace(/[),.;:'"\]]+$/, '');
    let u;
    try { u = new URL(cleaned); } catch { continue; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
    const host = u.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host === '::1') continue;
    if (/^127\./.test(host) || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) continue;
    if (IGNORE_HOSTS.has(host)) continue;
    const normalized = u.origin + (u.pathname === '/' ? '' : u.pathname);
    usable.push({ url: normalized, https: u.protocol === 'https:' });
  }
  if (!usable.length) return null;
  const httpsOnes = usable.filter((x) => x.https);
  const pool = httpsOnes.length ? httpsOnes : usable;
  return pool[pool.length - 1].url;
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

export function findInPath(names) {
  const dirs = String(process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  for (const name of names) {
    for (const dir of dirs) {
      const p = path.join(dir, name);
      if (isFile(p)) return p;
    }
  }
  return null;
}

/** 查找 cloudflared：显式路径 > 环境变量 CLOUDFLARED_PATH > 程序目录 bin/ > PATH */
export function findCloudflared(explicitPath, appDir) {
  const exeName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  if (explicitPath) {
    try {
      const p = path.resolve(explicitPath);
      return isFile(p) ? p : null;
    } catch { return null; }
  }
  const envPath = process.env.CLOUDFLARED_PATH;
  if (envPath) {
    try { const p = path.resolve(envPath); if (isFile(p)) return p; } catch { /* 继续查找 */ }
  }
  if (appDir) {
    const bundled = path.join(appDir, 'bin', exeName);
    if (isFile(bundled)) return bundled;
  }
  return findInPath([exeName]);
}

export function findSsh() {
  return findInPath(process.platform === 'win32' ? ['ssh.exe', 'ssh'] : ['ssh']);
}
